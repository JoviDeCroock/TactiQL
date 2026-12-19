/**
 * The edit-cost lenses in `tactiql lsp --stdio`: after a lens of `lensesIn`, on its line, what an edit of the module costs
 * its operations against the operations snapshot at the base (`editCost`, the base read as `tactiql diff` reads it): the
 * first two change lines of each and how many more, each with the command that shows all of its lines, and in the first
 * stage the note of what it does not count yet; the second stage once the whole check is made, by
 * workspace/codeLens/refresh where the editor takes it, else at its next request. No line gains or loses lenses when the
 * cost changes. Equal to what a fresh compiler given the same text answers, on both backends, on a copy of the todos
 * example in a git repository of its own.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Compiler, editCost, lensesIn, loadConfig, NOT_COUNTED, type EditCost } from '@tactiql/compiler';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { copyTodos, LspClient, positionAt, todos, uriOf, type Range } from './lspClient.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-lsp-costs-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const MARK = '﻿';
const LIST = readFileSync(join(todos, 'src', 'TodoList.tsx'), 'utf8');
/** TodoList fetching more comments of each todo, with a byte order mark and CR LF line ends: its query's cost changes. */
const MORE = MARK + LIST.replace('todo.comments({ first: 2 })', 'todo.comments({ first: 3 })').replace(/\r?\n/g, '\r\n');

type Lens = { range: Range; command?: { title: string; command: string; arguments?: [{ lines: string[] }] }; data?: { kind: string; name: string } };

/** A git repository of the copy, its snapshot committed on `main`: the base `tactiql diff` compares with. */
function committed(root: string): string {
  const git = (...args: string[]) => {
    const result = spawnSync('git', ['-c', 'user.name=tactiql', '-c', 'user.email=tactiql@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  };
  git('init', '-q', '-b', 'main');
  writeFileSync(join(root, '.gitignore'), 'node_modules\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  return readFileSync(join(root, 'tactiql.operations.graphql'), 'utf8');
}

describe.each(['typescript', 'tsrs'])('edit-cost lenses in tactiql lsp on %s', (backend) => {
  const project = (name: string) => copyTodos(join(scratch, `${backend}-${name}`), backend);
  /** What a fresh compiler given `text` for the file says each operation's cost is (`editCost`), and where its call's lens is. */
  const fresh = async (root: string, file: string, text: string, base: string, whole: boolean) => {
    const compiler = await Compiler.create(await loadConfig(root), undefined, { writes: false });
    try {
      compiler.update({ overlay: { [file]: text } });
      if (whole) compiler.check();
      const shift = text.startsWith(MARK) ? 1 : 0;
      const lenses = lensesIn(compiler, file)!;
      const lineOf = (name: string) => {
        const lens = lenses.find((each) => each.name === name);
        return lens && positionAt(text, lens.start + shift).line;
      };
      return { costs: editCost(compiler, file, base, { operations: whole })!, lineOf, lines: new Set(lenses.map((lens) => positionAt(text, lens.start + shift).line)) };
    } finally {
      compiler.close();
    }
  };
  /** The cost lenses of an entry, as the server shows them: its first two change lines, how many more, each showing all of its lines. */
  const shown = (entry: EditCost) => {
    const lines = entry.note ? [...entry.lines, entry.note] : entry.lines;
    const changes = entry.lines.slice(1).filter((line) => /^ {2}\S/.test(line)).map((line) => line.trim());
    const titles = [...changes.slice(0, 2), ...(changes.length > 2 ? [`${changes.length - 2} more`] : [])];
    return titles.map((title) => ({ title, command: 'tactiql.showCost', arguments: [{ lines }] }));
  };
  const lenses = (client: LspClient, file: string) => client.request<Lens[] | null>('textDocument/codeLens', { textDocument: { uri: uriOf(file) } });
  const costsOf = (found: Lens[]) => found.filter((lens) => lens.command?.command === 'tactiql.showCost');

  for (const refresh of [true, false]) {
    it(`shows the first stage's costs on the lenses' lines after an edit, then the second once the whole check is made${refresh ? ', asked again by workspace/codeLens/refresh' : ', at the next request (no refresh support)'}`, { timeout: compileLimit(30) }, async () => {
      const root = project(`costs-${refresh}`);
      const list = join(root, 'src', 'TodoList.tsx');
      const base = committed(root);
      const client = new LspClient(root);
      try {
        await client.initialize({ debounce: 600_000, idle: 600_000 }, refresh ? { codeLens: { refreshSupport: true } } : {});
        let mark = client.mark;
        client.open(list);
        await client.covered('file', uriOf(list), mark);
        // Nothing changed since the base: no costs.
        const before = (await lenses(client, list))!;
        expect(costsOf(before)).toEqual([]);
        const lineSet = (found: Lens[]) => new Set(found.map((lens) => lens.range.start.line));

        client.change(list, 2, MORE);
        const first = (await lenses(client, list))!;
        const expected = await fresh(root, list, MORE, base, false);
        const query = expected.costs.find((entry) => entry.kind === 'query' && entry.lines.length)!;
        expect(query).toMatchObject({ partial: true, note: NOT_COUNTED });
        const line = expected.lineOf(query.operation)!;
        // On the query's line: its lens, then its costs, then the note.
        const onLine = first.filter((lens) => lens.range.start.line === line);
        expect(onLine.slice(1).map((lens) => lens.command)).toEqual([...shown(query), { title: NOT_COUNTED, command: '' }]);
        // Every operation's, on its call's line (in the order of the lines).
        const sorted = (commands: unknown[]) => commands.map((command) => JSON.stringify(command)).sort();
        expect(sorted(costsOf(first).map((lens) => lens.command))).toEqual(sorted(expected.costs.filter((entry) => expected.lineOf(entry.operation) !== undefined).flatMap(shown)));
        // The lines that carry lenses: the same as before the edit, and as lensesIn's.
        expect(lineSet(first)).toEqual(lineSet(before));
        expect(lineSet(first)).toEqual(expected.lines);
        // Its command shows every line.
        mark = client.mark;
        expect(await client.request('workspace/executeCommand', onLine[1]!.command)).toBeNull();
        const message = await client.next((each) => (each.method === 'window/showMessage' ? (each.params as { message: string }).message : undefined), mark);
        expect(message).toBe([...query.lines, NOT_COUNTED].join('\n'));

        // Saved: the full stage makes the whole check, and the second stage is what the lenses say.
        mark = client.mark;
        writeFileSync(list, MORE);
        client.notifyAll([{ method: 'textDocument/didSave', params: { textDocument: { uri: uriOf(list) } } }]);
        await client.checked('full', mark);
        const refreshed = client.received.slice(mark).some((each) => each.method === 'workspace/codeLens/refresh');
        expect(refreshed).toBe(refresh);
        const second = (await lenses(client, list))!;
        const whole = await fresh(root, list, MORE, base, true);
        expect(whole.costs.every((entry) => !entry.partial)).toBe(true);
        const shownSecond = costsOf(second);
        expect(shownSecond.length).toBeGreaterThan(0);
        expect(second.some((lens) => lens.command?.title === NOT_COUNTED)).toBe(false);
        // The query's costs, on its line, as the second stage says them.
        const again = whole.costs.find((entry) => entry.operation === query.operation)!;
        expect(second.filter((lens) => lens.range.start.line === line).slice(1).map((lens) => lens.command)).toEqual(shown(again));
        expect(lineSet(second)).toEqual(lineSet(before));
      } finally {
        expect(await client.stop()).toBe(0);
      }
    });
  }

  it('shows no costs outside a git repository', { timeout: compileLimit(10) }, async () => {
    const root = project('no-git');
    const list = join(root, 'src', 'TodoList.tsx');
    const client = new LspClient(root);
    try {
      await client.initialize({ debounce: 600_000, idle: 600_000 });
      const mark = client.mark;
      client.open(list);
      await client.covered('file', uriOf(list), mark);
      client.change(list, 2, MORE);
      const found = (await lenses(client, list))!;
      expect(found.length).toBeGreaterThan(0);
      expect(costsOf(found)).toEqual([]);
    } finally {
      expect(await client.stop()).toBe(0);
    }
  });
});
