/**
 * Find references in `tactiql lsp --stdio`: every read of the field `readsAt` names, from its member in the generated
 * module or from a read in the code, at the places a fresh compiler given the same texts puts them, each in its file's
 * text as the editor has it (after a byte order mark, CR LF line ends); the member itself with `includeDeclaration`;
 * nothing for a version changed before the worker has its text. On a copy of the todos example, on the backends `backendOf` names.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Compiler, loadConfig, readsAt, type BackendName } from '@tactiql/compiler';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { copyTodos, LspClient, positionAt, textAt, todos, uriOf, type Range } from './lspClient.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-lsp-references-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const MARK = '﻿';
const ITEM = readFileSync(join(todos, 'src', 'TodoItem.tsx'), 'utf8');
/** TodoItem moved: CR LF line ends, a line above, and an astral character before the read of `user.name` on its line. */
const MOVED = `// a line above\r\n${ITEM.replace('alt={user.name}', 'title="🎉" alt={user.name}').replace(/\r?\n/g, '\r\n')}`;
const plain = (text: string) => (text.startsWith(MARK) ? text.slice(1) : text);

type Location = { uri: string; range: Range };

describe.each(['typescript', 'tsrs'])('find references in tactiql lsp on %s', (backend) => {
  const project = (name: string) => copyTodos(join(scratch, `${backend}-${name}`), backend);
  /**
   * The backend each test runs on. Both for the reads after an edit, which are readsAt's answer on the
   * checker's texts; one for when the answer is asked again, byte order marks and a stale version, which
   * test the server's ordering and positions (readsAt itself is compared on both by the compiler's tests).
   */
  const backendOf = {
    afterEdit: 'both',
    askedAgain: 'tsrs',
    byteOrderMark: 'typescript',
    staleVersion: 'tsrs',
  } as const satisfies Record<string, BackendName | 'both'>;
  /** Whether the test runs on this backend (`backendOf`). */
  const on = (test: keyof typeof backendOf) => backendOf[test] === 'both' || backendOf[test] === backend;
  /** Where the generated module declares `type.field`: the member's name, in the interface of the type. */
  const member = (types: string, type: string, field: string) => {
    // `export interface User {` or `export type User = {`.
    const declared = Math.max(types.indexOf(`export interface ${type} {`), types.indexOf(`export type ${type} = {`));
    const start = types.indexOf(`  readonly ${field}`, declared) + '  readonly '.length;
    return { start, end: start + field.length };
  };
  /**
   * What a fresh compiler given `overlay` says the references are at `offset` of `file`'s text without its mark: the
   * reads `readsAt` lists (with the members of its fields first, `declaration`), each in its file's text as the editor has
   * it (the overlay's, or the file's).
   */
  const fresh = async (
    root: string,
    overlay: Record<string, string>,
    file: string,
    offset: number,
    declaration: boolean,
  ): Promise<Location[] | null> => {
    const compiler = await Compiler.create(await loadConfig(root), undefined, { writes: false });
    try {
      compiler.update({ overlay });
      const textOf = (path: string) => overlay[path] ?? readFileSync(path, 'utf8');
      const found = readsAt(compiler, file, offset);
      if (!found) return null;
      const place = (path: string, start: number, end: number): Location => {
        const text = textOf(path);
        const shift = text.startsWith(MARK) ? 1 : 0;
        return {
          uri: uriOf(path),
          range: { start: positionAt(text, start + shift), end: positionAt(text, end + shift) },
        };
      };
      const generated = compiler.config.output;
      // The member's name, which readsAt answers on.
      const members = declaration
        ? found.fields.map((field) => {
            const [type, name] = field.split('.') as [string, string];
            const { start, end } = member(textOf(generated), type, name);
            expect(readsAt(compiler, generated, start)?.fields).toEqual([field]);
            return place(generated, start, end);
          })
        : [];
      return [...members, ...found.reads.map((read) => place(read.file, read.start, read.end))];
    } finally {
      compiler.close();
    }
  };
  /** The references the server answers at `offset` of the document's `text`. */
  const references = (client: LspClient, file: string, text: string, offset: number, includeDeclaration: boolean) =>
    client.request<Location[] | null>('textDocument/references', {
      textDocument: { uri: uriOf(file) },
      position: positionAt(text, offset),
      context: { includeDeclaration },
    });

  it.runIf(on('afterEdit'))(
    'answers the reads readsAt lists on a fresh compiler with the same texts, from a read and from the generated member, after an edit that moves a read before any stage ran',
    { timeout: compileLimit(20) },
    async () => {
      const root = project('moves');
      const item = join(root, 'src', 'TodoItem.tsx');
      const generated = join(root, 'src', 'graphql.ts');
      const types = readFileSync(generated, 'utf8');
      const name = member(types, 'User', 'name');
      const read = (text: string) => text.indexOf('user.name') + 'user.'.length;
      const client = new LspClient(root);
      try {
        // No stage runs on its own after a change: the request sends the text it is asked in.
        const { capabilities } = await client.initialize({ debounce: 600_000, idle: 600_000 });
        expect(capabilities.referencesProvider).toBe(true);
        const mark = client.mark;
        client.open(item);
        client.open(generated);
        await client.covered('file', uriOf(item), mark);
        for (const declaration of [true, false]) {
          const found = await references(client, item, ITEM, read(ITEM), declaration);
          expect(found).toEqual(await fresh(root, {}, item, read(ITEM), declaration));
          // Of User.name: in TodoItem and in other modules, and the member first when asked for.
          expect(found!.map((location) => location.uri)).toContain(uriOf(join(root, 'src', 'Header.tsx')));
          expect(found!.some((location) => location.uri === uriOf(generated))).toBe(declaration);
          if (declaration) expect(textAt(types, found![0]!.range)).toBe('name');
          // From the member: the same.
          expect(await references(client, generated, types, name.start + 1, declaration)).toEqual(found);
        }

        // TodoItem changed and not checked yet: its read where the text has it now, asked from the member.
        client.change(item, 2, MOVED);
        const moved = await references(client, generated, types, name.start, false);
        expect(moved).toEqual(await fresh(root, { [item]: MOVED }, item, read(MOVED), false));
        const inItem = moved!.filter((location) => location.uri === uriOf(item));
        expect(inItem.map((location) => textAt(MOVED, location.range))).toEqual(['user.name']);
        expect(inItem[0]!.range.start).toEqual(positionAt(MOVED, MOVED.indexOf('user.name')));
        // Where nothing is read: nothing (the editor's own references).
        expect(await references(client, item, MOVED, MOVED.indexOf('a line above'), true)).toBeNull();
        expect(await fresh(root, { [item]: MOVED }, item, MOVED.indexOf('a line above'), true)).toBeNull();
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('askedAgain'))(
    'answers in the texts the editor has when the answer comes, also after another document that holds a read changed while the worker answered',
    { timeout: compileLimit(20) },
    async () => {
      const root = project('other-moved');
      const item = join(root, 'src', 'TodoItem.tsx');
      const generated = join(root, 'src', 'graphql.ts');
      const types = readFileSync(generated, 'utf8');
      const name = member(types, 'User', 'name');
      const client = new LspClient(root);
      try {
        await client.initialize();
        const mark = client.mark;
        client.open(item);
        client.open(generated);
        client.notify('textDocument/didSave', { textDocument: { uri: uriOf(item) } });
        // The whole check of these texts has run: the request is asked of the worker at once.
        await client.checked('full', mark);
        // Asked from the member; TodoItem moves its read before the worker's answer comes back, which is asked again in the new texts.
        const moved = await client.requestThen<Location[] | null>(
          'textDocument/references',
          {
            textDocument: { uri: uriOf(generated) },
            position: positionAt(types, name.start),
            context: { includeDeclaration: false },
          },
          [
            {
              method: 'textDocument/didChange',
              params: { textDocument: { uri: uriOf(item), version: 2 }, contentChanges: [{ text: MOVED }] },
            },
          ],
        );
        const expected = await fresh(root, { [item]: MOVED }, item, MOVED.indexOf('user.name') + 'user.'.length, false);
        expect(moved).toEqual(expected);
        expect(
          moved!.filter((location) => location.uri === uriOf(item)).map((location) => location.range.start),
        ).toEqual([positionAt(MOVED, MOVED.indexOf('user.name'))]);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('byteOrderMark'))(
    'places reads in a file that starts with a byte order mark, open as a buffer or as the file, asked from it or from the member',
    { timeout: compileLimit(20) },
    async () => {
      const root = project('bom');
      const item = join(root, 'src', 'TodoItem.tsx');
      const generated = join(root, 'src', 'graphql.ts');
      const types = readFileSync(generated, 'utf8');
      const name = member(types, 'User', 'name');
      const marked = MARK + MOVED;
      const client = new LspClient(root);
      try {
        await client.initialize();
        client.open(generated);
        // Offsets the compiler takes are in the text without the mark; the editor's position is in the text with it.
        const expected = await fresh(
          root,
          { [item]: marked },
          item,
          plain(marked).indexOf('user.name') + 'user.'.length,
          true,
        );
        // Just before the read, nothing: an offset not taken past the mark would be on the read.
        const before = marked.indexOf('{user.name');
        expect(await fresh(root, { [item]: marked }, item, before - 1, true)).toBeNull();
        for (const onDisk of [false, true]) {
          if (onDisk) writeFileSync(item, marked);
          const mark = client.mark;
          if (onDisk)
            client.notifyAll([
              { method: 'textDocument/didClose', params: { textDocument: { uri: uriOf(item) } } },
              LspClient.opening(item, marked, 3),
            ]);
          else client.open(item, marked);
          await client.covered('file', uriOf(item), mark);
          const found = await references(client, item, marked, marked.indexOf('user.name') + 'user.'.length, true);
          expect(found).toEqual(expected);
          expect(
            found!.filter((location) => location.uri === uriOf(item)).map((location) => textAt(marked, location.range)),
          ).toEqual(['user.name']);
          expect(await references(client, generated, types, name.start, true)).toEqual(expected);
          expect(await references(client, item, marked, before, true)).toBeNull();
        }
        // Closed: the file, read from disk with its mark, the same places.
        client.notifyAll([{ method: 'textDocument/didClose', params: { textDocument: { uri: uriOf(item) } } }]);
        expect(await references(client, generated, types, name.start, true)).toEqual(expected);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('staleVersion'))(
    'answers a request asked at a version that changes before the worker has its text with nothing, never from another text',
    { timeout: compileLimit(10) },
    async () => {
      const root = project('newer');
      const item = join(root, 'src', 'TodoItem.tsx');
      const client = new LspClient(root);
      try {
        // Every job waits for `tactiql/release`: the request at version 2 waits for the job that sends its text.
        await client.initialize({ holdJobs: true });
        const held = (from: number) =>
          client.next((message) => (message.method === 'tactiql/held' ? message : undefined), from);
        let mark = client.mark;
        client.open(item);
        await held(mark);
        mark = client.mark;
        await client.request('tactiql/release', null);
        await held(mark);
        mark = client.mark;
        await client.request('tactiql/release', null);
        await client.covered('file', uriOf(item), mark);

        client.change(item, 2, MOVED);
        const asked = references(client, item, MOVED, MOVED.indexOf('user.name') + 'user.'.length, true);
        // Version 3 puts other text where the position was.
        client.change(item, 3, ITEM);
        expect(await asked).toBeNull();
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );
});
