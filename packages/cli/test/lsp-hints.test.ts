/**
 * Inlay hints in `tactiql lsp --stdio`: after a list read inside a list, the most objects it is fetched for
 * (`listHintsIn`), for the range the editor asks about, label and tooltip as the compiler gives them. The server asks
 * only what is known without a check or a link (`operations: 'known'`, as hints are asked on every scroll): a read whose
 * hint waits for the whole check shows none, and once the check is made the server asks the editor for the hints again
 * (workspace/inlayHint/refresh). Then equal to what a fresh compiler given the same text answers, after an edit that
 * moves the read, in a text with a byte order mark. On a copy of the todos example.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Compiler, listHintsIn, loadConfig, type BackendName } from '@tactiql/compiler';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { countRequests } from '../../compiler/bench/app.ts';
import { runJob, runQuestion } from '../src/lsp/jobs.ts';
import { copyTodos, LspClient, positionAt, textAt, todos, uriOf, type Position } from './lspClient.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-lsp-hints-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const MARK = '﻿';
const LIST = readFileSync(join(todos, 'src', 'TodoList.tsx'), 'utf8');
/** The read of a list inside the list of todos. */
const COMMENTS = 'todo.comments({ first: 2 })';
/** TodoList moved: CR LF line ends, a line above, and an astral character before the comments' read on its line. */
const MOVED = `// a line above\r\n${LIST.replace(`{${COMMENTS}`, `{"🎉" && ${COMMENTS}`).replace(/\r?\n/g, '\r\n')}`;

type Hint = { position: Position; label: string; tooltip: string; paddingLeft: boolean };

describe.each<BackendName>(['typescript', 'tsrs'])('inlay hints in tactiql lsp on %s', (backend) => {
  /**
   * The backend each test runs on: one, alternating. What a hint says is listHintsIn's, tested on both backends with the
   * compiler; here the server places the hints of the range asked, and decides when they are known, the same whatever
   * checker answers.
   */
  const backendOf = { moves: 'tsrs', marks: 'typescript', requests: 'typescript' } as const satisfies Record<
    string,
    BackendName
  >;
  const on = (test: keyof typeof backendOf) => backendOf[test] === backend;
  const project = (name: string) => copyTodos(join(scratch, `${backend}-${name}`), backend);
  /** What a fresh compiler given `text` for the file says the hints of each range (from, to) of the text are, each at its place in the text (with its mark). */
  const fresh = async (
    root: string,
    file: string,
    text: string,
    ranges: readonly (readonly [number, number])[],
  ): Promise<Hint[][]> => {
    const compiler = await Compiler.create(await loadConfig(root), undefined, { writes: false });
    try {
      compiler.update({ overlay: { [file]: text } });
      const shift = text.startsWith(MARK) ? 1 : 0;
      return ranges.map(([start, end]) =>
        listHintsIn(compiler, file, Math.max(0, start - shift), Math.max(0, end - shift)).map((hint) => ({
          position: positionAt(text, hint.at + shift),
          label: hint.label,
          tooltip: hint.tooltip,
          paddingLeft: true,
        })),
      );
    } finally {
      compiler.close();
    }
  };
  const hints = (client: LspClient, file: string, text: string, start: number, end: number) =>
    client.request<Hint[] | null>('textDocument/inlayHint', {
      textDocument: { uri: uriOf(file) },
      range: { start: positionAt(text, start), end: positionAt(text, end) },
    });
  /** Saves the document and waits for the whole check it starts. */
  const saved = async (client: LspClient, file: string) => {
    const mark = client.mark;
    client.notify('textDocument/didSave', { textDocument: { uri: uriOf(file) } });
    await client.checked('full', mark);
    return mark;
  };

  it.runIf(on('moves'))(
    'answers listHintsIn of a fresh compiler with the same text for the range asked once the whole check is made, asking the editor to refresh then, and none for a read that waits for it',
    { timeout: compileLimit(16) },
    async () => {
      const root = project('moves');
      const list = join(root, 'src', 'TodoList.tsx');
      const client = new LspClient(root);
      try {
        const { capabilities } = await client.initialize(
          { debounce: 600_000, idle: 600_000 },
          { inlayHint: { refreshSupport: true } },
        );
        expect(capabilities.inlayHintProvider).toBe(true);
        const mark = client.mark;
        client.open(list);
        await client.covered('file', uriOf(list), mark);
        for (const text of [LIST, MOVED]) {
          if (text === MOVED) {
            client.change(list, 2, MOVED);
            // Not checked whole: the comments' hint waits for it.
            expect(await hints(client, list, text, 0, text.length)).toEqual([]);
            writeFileSync(list, MOVED);
          }
          const from = await saved(client, list);
          await client.next(
            (message) => (message.method === 'workspace/inlayHint/refresh' ? message : undefined),
            from,
          );
          const above = text.indexOf('return (');
          const [all, before] = await fresh(root, list, text, [
            [0, text.length],
            [0, above],
          ]);
          const found = await hints(client, list, text, 0, text.length);
          expect(found).toEqual(all);
          // After the comments' read, inside the list of todos.
          const after = positionAt(text, text.indexOf(COMMENTS) + COMMENTS.length);
          expect(found!.map((hint) => hint.position)).toContainEqual(after);
          expect(found!.find((hint) => hint.position.line === after.line)!.label).toMatch(/^×/);
          // A range above it: none of it.
          const inRange = await hints(client, list, text, 0, above);
          expect(inRange).toEqual(before);
          expect(inRange!.map((hint) => hint.position)).not.toContainEqual(after);
        }
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('marks'))(
    'places the hints of a text that starts with a byte order mark, open as a buffer or as the file, and sends no refresh to an editor that does not take it',
    { timeout: compileLimit(12) },
    async () => {
      const root = project('bom');
      const list = join(root, 'src', 'TodoList.tsx');
      const marked = MARK + MOVED;
      const client = new LspClient(root);
      try {
        await client.initialize();
        for (const onDisk of [false, true]) {
          if (onDisk) writeFileSync(list, marked);
          const mark = client.mark;
          if (onDisk)
            client.notifyAll([
              { method: 'textDocument/didClose', params: { textDocument: { uri: uriOf(list) } } },
              LspClient.opening(list, marked, 3),
            ]);
          else client.open(list, marked);
          await client.covered('file', uriOf(list), mark);
          await saved(client, list);
          expect(client.received.slice(mark).some((message) => message.method === 'workspace/inlayHint/refresh')).toBe(
            false,
          );
          const found = await hints(client, list, marked, 0, marked.length);
          expect(found).toEqual((await fresh(root, list, marked, [[0, marked.length]]))[0]);
          const after = positionAt(marked, marked.indexOf(COMMENTS) + COMMENTS.length);
          expect(found!.map((hint) => hint.position)).toContainEqual(after);
          expect(textAt(marked, { start: positionAt(marked, marked.indexOf(COMMENTS)), end: after })).toBe(COMMENTS);
        }
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('requests'))(
    'asks the checker nothing for hints, before the whole check (a read that waits for it shows none) and after it',
    { timeout: compileLimit(10) },
    async () => {
      const file = join(todos, 'src', 'TodoList.tsx');
      const compiler = await Compiler.create({ ...(await loadConfig(todos)), backend }, undefined, { writes: false });
      try {
        const job = (stage: 'module' | 'full') =>
          runJob(compiler, {
            type: 'job',
            stage,
            files: [file],
            generation: 0,
            overlay: {},
            asOnDisk: {},
            restored: [],
            changed: [],
            created: [],
            deleted: [],
          });
        // The bench's counter wraps the checker's transport: the same object, typed from the compiler's sources.
        const counted = countRequests(compiler as unknown as Parameters<typeof countRequests>[0]);
        const requests = () => [...counted.values()].reduce((sum, count) => sum + count, 0);
        const ask = () => {
          const before = requests();
          const found = runQuestion(compiler, {
            type: 'question',
            id: 0,
            kind: 'hints',
            file,
            text: LIST,
            range: { start: { line: 0, character: 0 }, end: positionAt(LIST, LIST.length) },
          }).answer as Hint[];
          return { found, requests: requests() - before };
        };
        job('module');
        // Without the whole check, the hints of the list inside a list link the project's operations: about a whole check.
        expect(ask()).toEqual({ found: [], requests: 0 });
        job('full');
        const whole = ask();
        expect(whole.requests).toBe(0);
        expect(whole.found).toEqual(
          (await fresh(todos, file, LIST, [[0, LIST.length]]))[0]!.map(({ paddingLeft: _, ...hint }) => hint),
        );
        expect(whole.found.length).toBeGreaterThan(0);
      } finally {
        compiler.close();
      }
    },
  );
});
