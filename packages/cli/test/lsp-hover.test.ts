/**
 * Hover in `tactiql lsp --stdio`: what `hoverAt` answers on a fresh compiler given the same texts, at the read under
 * the position, in the text of the version asked about and no other; on a copy of the todos example, on the backends `backendOf` names.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Compiler, hoverAt, loadConfig, type BackendName } from '@tactiql/compiler';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { PENDING_NOTE } from '../src/lsp/jobs.ts';
import { runner } from '../src/runner.ts';
import { copyTodos, LspClient, positionAt, textAt, todos, uriOf, type Range } from './lspClient.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-lsp-hover-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const MARK = '﻿';
const ITEM = readFileSync(join(todos, 'src', 'TodoItem.tsx'), 'utf8');
/**
 * TodoItem moved: CR LF line ends, a line above, and an astral character before the read of `user.name` on its line;
 * below it, a property of an ordinary object the schema also has, and a read of a value typed with part of `User`.
 */
const MOVED = `// a line above\r\n${ITEM.replace('alt={user.name}', 'title="🎉" alt={user.name}').replace(/\r?\n/g, '\r\n')}\r\nconst SIZES = { avatar: 24 };\r\nexport const avatarSize = SIZES.avatar;\r\nexport function named(u: Pick<User, 'name'>) { return u.name; }\r\n`;

/** Seven more queries that render TodoItem: a read of it is fetched by more operations than a hover lists. */
const MANY = `import { startQuery } from './graphql';\nimport { TodoItem } from './TodoItem';\n${Array.from(
  { length: 7 },
  (_, index) =>
    `export function Many${index}() { return <>{startQuery().todos({ limit: ${index + 1} }).map((todo) => <TodoItem key={todo.id} todo={todo} />)}</>; }\n`,
).join('')}`;

type Hover = { contents: { kind: string; value: string }; range: Range } | null;

describe.each(['typescript', 'tsrs'])('hover in tactiql lsp on %s', (backend) => {
  const project = (name: string) => copyTodos(join(scratch, `${backend}-${name}`), backend);
  /**
   * The backend each test runs on. Both for the hover after an edit, which is hoverAt's answer on the
   * checker's text; one for byte order marks and a stale version, which test where the server moves
   * positions and when it answers (hoverAt itself is compared on both backends by the compiler's tests).
   */
  const backendOf = { afterEdit: 'both', byteOrderMark: 'tsrs', staleVersion: 'typescript' } as const satisfies Record<
    string,
    BackendName | 'both'
  >;
  /** Whether the test runs on this backend (`backendOf`). */
  const on = (test: keyof typeof backendOf) => backendOf[test] === 'both' || backendOf[test] === backend;
  /**
   * What `hoverAt` answers on a fresh compiler given `text` for the file, at `delta` into the first `at` of it, in the
   * text without a mark: with `operations: 'known'` (what the server asks), or the whole hover (`all`, what the server
   * shows once the session's whole check holds the operations). The Markdown as the server shows it: a pending one
   * says that a save computes what it does not say yet.
   */
  const fresh = async (
    root: string,
    file: string,
    text: string,
    at: string,
    delta: number,
    operations: 'known' | 'all' = 'known',
  ) => {
    const compiler = await Compiler.create(await loadConfig(root), undefined, { writes: false });
    try {
      compiler.update({ overlay: { [file]: text } });
      const plain = text.startsWith(MARK) ? text.slice(1) : text;
      const found = hoverAt(compiler, file, plain.indexOf(at) + delta, { operations });
      return found && { ...found, markdown: found.pending ? `${found.markdown} ${PENDING_NOTE}` : found.markdown };
    } finally {
      compiler.close();
    }
  };
  /** The hover the server answers at `delta` into the first `at` of the document's `text`. */
  const hover = (client: LspClient, file: string, text: string, at: string, delta: number) =>
    client.request<Hover>('textDocument/hover', {
      textDocument: { uri: uriOf(file) },
      position: positionAt(text, text.indexOf(at) + delta),
    });

  it.runIf(on('afterEdit'))(
    'answers what hoverAt answers on a fresh compiler with the same text, after an edit that moves the read before any stage ran',
    { timeout: compileLimit(12) },
    async () => {
      const root = project('moves');
      const item = join(root, 'src', 'TodoItem.tsx');
      writeFileSync(join(root, 'src', 'Many.tsx'), MANY);
      const client = new LspClient(root);
      try {
        // No stage runs on its own after a change: the hover sends the text it is asked in.
        const { capabilities } = await client.initialize({ debounce: 600_000, idle: 600_000 });
        expect(capabilities.hoverProvider).toBe(true);
        const mark = client.mark;
        client.open(item);
        await client.covered('file', uriOf(item), mark);
        const first = await hover(client, item, ITEM, 'user.name', 'user.'.length);
        const expected = (await fresh(root, item, ITEM, 'user.name', 'user.'.length))!;
        expect(first).toEqual({ contents: { kind: 'markdown', value: expected.markdown }, range: expect.anything() });
        expect(textAt(ITEM, first!.range)).toBe('user.name');
        expect(first!.contents.value).toContain('**User.name**');
        // No whole check yet: the operations are not computed, and the hover says a save computes them (PENDING_NOTE).
        expect(expected.pending).toBe(true);
        expect(first!.contents.value).toContain(PENDING_NOTE);

        client.change(item, 2, MOVED);
        const moved = await hover(client, item, MOVED, 'user.name', 'user.'.length);
        const again = (await fresh(root, item, MOVED, 'user.name', 'user.'.length))!;
        expect(moved?.contents.value).toBe(again.markdown);
        expect(textAt(MOVED, moved!.range)).toBe('user.name');
        expect(moved!.range.start).toEqual(positionAt(MOVED, MOVED.indexOf('user.name')));
        // Where nothing is read: nothing (the editor's own hover).
        expect(await hover(client, item, MOVED, 'a line above', 2)).toBeNull();
        expect(await fresh(root, item, MOVED, 'a line above', 2)).toBeUndefined();
        // A property of an ordinary object the schema also has: nothing (the editor's own hover).
        expect(await hover(client, item, MOVED, 'SIZES.avatar', 'SIZES.'.length)).toBeNull();
        expect(await fresh(root, item, MOVED, 'SIZES.avatar', 'SIZES.'.length)).toBeUndefined();
        // A read of a value typed with part of a schema type: which types have the field, and the note.
        const picked = await hover(client, item, MOVED, 'u.name', 'u.'.length);
        expect(picked?.contents.value).toBe((await fresh(root, item, MOVED, 'u.name', 'u.'.length))!.markdown);
        expect(picked?.contents.value).toBe(
          `\`name\` is a field of \`User\`. Whether this value is schema data is not computed yet. ${PENDING_NOTE}`,
        );

        // Saved: the whole check runs, and the same hover shows the operations, as the whole hover on a fresh compiler; past
        // the ones it lists, the `tactiql why` that lists every one, as the project runs tactiql (`npx --no -- tactiql`).
        writeFileSync(item, MOVED);
        const saved = client.mark;
        client.notify('textDocument/didSave', { textDocument: { uri: uriOf(item) } });
        await client.checked('full', saved);
        const whole = (await fresh(root, item, MOVED, 'user.name', 'user.'.length, 'all'))!;
        expect(whole.pending).toBeUndefined();
        const why = /`tactiql why src\/TodoItem\.tsx:\d+:\d+` lists them all$/.exec(whole.markdown)?.[0];
        expect(why).toBeDefined();
        expect(runner(root)).not.toBe('tactiql');
        expect((await hover(client, item, MOVED, 'user.name', 'user.'.length))?.contents.value).toBe(
          whole.markdown.replace(why!, why!.replace('tactiql', runner(root))),
        );
        // The whole check finds no schema data in it: the editor's own hover.
        expect(await hover(client, item, MOVED, 'SIZES.avatar', 'SIZES.'.length)).toBeNull();
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('byteOrderMark'))(
    'answers in a text that starts with a byte order mark, open as a buffer or as the file',
    { timeout: compileLimit(12) },
    async () => {
      const root = project('bom');
      const item = join(root, 'src', 'TodoItem.tsx');
      const marked = MARK + MOVED;
      const client = new LspClient(root);
      try {
        await client.initialize();
        const expected = (await fresh(root, item, marked, 'user.name', 'user.'.length))!;
        // Just before the read, nothing: an offset not taken past the mark would be on the read.
        expect(await fresh(root, item, marked, '{user.name', 0)).toBeUndefined();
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
          const found = await hover(client, item, marked, 'user.name', 'user.'.length);
          expect(found?.contents.value).toBe(expected.markdown);
          expect(textAt(marked, found!.range)).toBe('user.name');
          expect(await hover(client, item, marked, '{user.name', 0)).toBeNull();
        }
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('staleVersion'))(
    'answers a hover asked at a version that changes before the worker has its text with nothing, never from another text',
    { timeout: compileLimit(10) },
    async () => {
      const root = project('newer');
      const item = join(root, 'src', 'TodoItem.tsx');
      const client = new LspClient(root);
      try {
        // Every job waits for `tactiql/release`: the hover at version 2 waits for the job that sends its text.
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
        const asked = hover(client, item, MOVED, 'user.name', 'user.'.length);
        // Version 3 puts other text where the position was.
        client.change(item, 3, ITEM);
        expect(await asked).toBeNull();
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );
});
