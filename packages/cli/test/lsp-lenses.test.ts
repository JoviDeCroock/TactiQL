/**
 * Code lenses in `tactiql lsp --stdio`: `lensesIn`'s first stage for an open module, each lens's title as the compiler
 * gives it, at once for an operation and on codeLens/resolve (`resolveLens`) for a fragment and a mutation; equal to
 * what a fresh compiler given the same texts answers, after an edit that moves the lenses, in a text with a byte order
 * mark. On both backends, on a copy of the todos example.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Compiler, lensesIn, loadConfig, resolveLens } from '@tactiql/compiler';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { copyTodos, LspClient, positionAt, textAt, todos, uriOf, type Range } from './lspClient.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-lsp-lenses-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const MARK = '﻿';
const LIST = readFileSync(join(todos, 'src', 'TodoList.tsx'), 'utf8');
/** TodoList moved: CR LF line ends, a line above, and an astral character before the query's start on its line. */
const MOVED = `// a line above\r\n${LIST.replace('const query = startQuery();', 'const party = "🎉"; const query = startQuery();').replace(/\r?\n/g, '\r\n')}`;

type Lens = { range: Range; command?: { title: string; command: string }; data?: { kind: string; uri: string; version: number; name: string; title: string } };

describe.each(['typescript', 'tsrs'])('code lenses in tactiql lsp on %s', (backend) => {
  const project = (name: string) => copyTodos(join(scratch, `${backend}-${name}`), backend);
  /**
   * What a fresh compiler given `text` for the file says the lenses are: each at its range in the text (with its mark),
   * a fragment's and a mutation's to resolve (with their second stage, `resolved`), an operation's with its title.
   */
  const fresh = async (root: string, file: string, text: string, version: number) => {
    const compiler = await Compiler.create(await loadConfig(root), undefined, { writes: false });
    try {
      compiler.update({ overlay: { [file]: text } });
      const shift = text.startsWith(MARK) ? 1 : 0;
      const lenses = lensesIn(compiler, file)!;
      const resolved = new Map(lenses.map((lens) => [lens.name, resolveLens(compiler, file, lens.name)!.title]));
      const shown: Lens[] = lenses.map((lens) => {
        const range = { start: positionAt(text, lens.start + shift), end: positionAt(text, lens.end + shift) };
        return lens.kind === 'fragment' || lens.operationKind === 'mutation'
          ? { range, data: { kind: 'lens', uri: uriOf(file), version, name: lens.name, title: lens.title } }
          : { range, command: { title: lens.title, command: '' } };
      });
      return { shown, resolved };
    } finally {
      compiler.close();
    }
  };
  const lenses = (client: LspClient, file: string) => client.request<Lens[] | null>('textDocument/codeLens', { textDocument: { uri: uriOf(file) } });
  const resolve = (client: LspClient, lens: Lens) => client.request<Lens>('codeLens/resolve', lens);

  it('answers lensesIn and, on resolve, resolveLens of a fresh compiler with the same text, before and after an edit that moves them', { timeout: compileLimit(20) }, async () => {
    const root = project('moves');
    const list = join(root, 'src', 'TodoList.tsx');
    const client = new LspClient(root);
    try {
      // No stage runs on its own after a change: the request sends the text it is asked in.
      const { capabilities } = await client.initialize({ debounce: 600_000, idle: 600_000 });
      expect(capabilities.codeLensProvider).toEqual({ resolveProvider: true });
      const mark = client.mark;
      client.open(list);
      await client.covered('file', uriOf(list), mark);
      for (const [version, text] of [[1, LIST], [2, MOVED]] as const) {
        if (version === 2) client.change(list, 2, MOVED);
        const found = await lenses(client, list);
        const expected = await fresh(root, list, text, version);
        expect(found).toEqual(expected.shown);
        // The query's lens on its call; a mutation's to resolve.
        expect(found!.map((lens) => textAt(text, lens.range))).toContain('startQuery()');
        expect(found!.some((lens) => lens.data?.name.endsWith('Mutation'))).toBe(true);
        for (const lens of found!.filter((each) => each.data)) {
          expect(await resolve(client, lens)).toEqual({ ...lens, command: { title: expected.resolved.get(lens.data!.name), command: '' } });
        }
      }
      // A lens of the version before: its first stage's title, nothing of another text.
      const [old] = (await fresh(root, list, LIST, 1)).shown.filter((lens) => lens.data);
      expect(await resolve(client, old!)).toEqual({ ...old, command: { title: old!.data!.title, command: '' } });
    } finally {
      expect(await client.stop()).toBe(0);
    }
  });

  it('places the lenses of a text that starts with a byte order mark, open as a buffer or as the file', { timeout: compileLimit(16) }, async () => {
    const root = project('bom');
    const list = join(root, 'src', 'TodoList.tsx');
    const marked = MARK + MOVED;
    const client = new LspClient(root);
    try {
      await client.initialize();
      for (const onDisk of [false, true]) {
        if (onDisk) writeFileSync(list, marked);
        const version = onDisk ? 3 : 1;
        const mark = client.mark;
        if (onDisk) client.notifyAll([{ method: 'textDocument/didClose', params: { textDocument: { uri: uriOf(list) } } }, LspClient.opening(list, marked, version)]);
        else client.open(list, marked);
        await client.covered('file', uriOf(list), mark);
        const found = await lenses(client, list);
        expect(found).toEqual((await fresh(root, list, marked, version)).shown);
        expect(found!.map((lens) => textAt(marked, lens.range))).toContain('startQuery()');
      }
    } finally {
      expect(await client.stop()).toBe(0);
    }
  });
});
