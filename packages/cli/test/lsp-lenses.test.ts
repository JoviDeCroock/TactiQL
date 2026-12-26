/**
 * Code lenses in `tactiql lsp --stdio`: `lensesIn`'s first stage for an open module, each lens's title as the compiler
 * gives it, at once for an operation and on codeLens/resolve for a fragment and a mutation. A lens resolves to its
 * second stage (`resolveLens`) only while the worker holds the whole check of the texts, and the server asks the editor
 * for the lenses again (workspace/codeLens/refresh) once it does; before, a lens keeps its first stage, which costs no
 * checker request beyond the module's own. Equal to what a fresh compiler given the same texts answers, after an edit
 * that moves the lenses, in a text with a byte order mark. On a copy of the todos example.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Compiler, lensesIn, loadConfig, resolveLens, type BackendName } from '@tactiql/compiler';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { countRequests } from '../../compiler/bench/app.ts';
import { runJob, runQuestion } from '../src/lsp/jobs.ts';
import type { WireLens } from '../src/lsp/wire.ts';
import { copyTodos, LspClient, positionAt, textAt, todos, uriOf, type Range } from './lspClient.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-lsp-lenses-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const MARK = '﻿';
const LIST = readFileSync(join(todos, 'src', 'TodoList.tsx'), 'utf8');
/** TodoList moved: CR LF line ends, a line above, and an astral character before the query's start on its line. */
const MOVED = `// a line above\r\n${LIST.replace('const query = startQuery();', 'const party = "🎉"; const query = startQuery();').replace(/\r?\n/g, '\r\n')}`;

type Lens = {
  range: Range;
  command?: { title: string; command: string };
  data?: { kind: string; uri: string; version: number; name: string; title: string };
};

describe.each<BackendName>(['typescript', 'tsrs'])('code lenses in tactiql lsp on %s', (backend) => {
  /**
   * The backend each test runs on: one, alternating. What a lens says is lensesIn's and resolveLens's, tested on both
   * backends with the compiler; here the server places the lenses, and decides when a lens is resolved, the same
   * whatever checker answers.
   */
  const backendOf = { moves: 'typescript', marks: 'tsrs', requests: 'tsrs' } as const satisfies Record<
    string,
    BackendName
  >;
  const on = (test: keyof typeof backendOf) => backendOf[test] === backend;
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
  const lenses = (client: LspClient, file: string) =>
    client.request<Lens[] | null>('textDocument/codeLens', { textDocument: { uri: uriOf(file) } });
  const resolve = (client: LspClient, lens: Lens) => client.request<Lens>('codeLens/resolve', lens);

  it.runIf(on('moves'))(
    'answers lensesIn of a fresh compiler with the same text; resolves a lens to resolveLens while the whole check of the text is held, asking the editor to refresh once it is, and to its first stage after an edit',
    { timeout: compileLimit(16) },
    async () => {
      const root = project('moves');
      const list = join(root, 'src', 'TodoList.tsx');
      const client = new LspClient(root);
      try {
        // No stage runs on its own after a change: the request sends the text it is asked in.
        const { capabilities } = await client.initialize(
          { debounce: 600_000, idle: 600_000 },
          { codeLens: { refreshSupport: true } },
        );
        expect(capabilities.codeLensProvider).toEqual({ resolveProvider: true });
        let mark = client.mark;
        client.open(list);
        await client.covered('file', uriOf(list), mark);
        // Saved: the whole check, then the editor is asked for the lenses again.
        mark = client.mark;
        client.notify('textDocument/didSave', { textDocument: { uri: uriOf(list) } });
        await client.checked('full', mark);
        await client.next((message) => (message.method === 'workspace/codeLens/refresh' ? message : undefined), mark);
        const held = await fresh(root, list, LIST, 1);
        const found = await lenses(client, list);
        expect(found).toEqual(held.shown);
        expect(found!.map((lens) => textAt(LIST, lens.range))).toContain('startQuery()');
        const toResolve = found!.filter((each) => each.data);
        expect(toResolve.some((lens) => lens.data!.name.endsWith('Mutation'))).toBe(true);
        for (const lens of toResolve)
          expect(await resolve(client, lens)).toEqual({
            ...lens,
            command: { title: held.resolved.get(lens.data!.name), command: '' },
          });
        // A second stage says more than the first: the resolve above is not the first stage's title.
        expect(toResolve.some((lens) => held.resolved.get(lens.data!.name) !== lens.data!.title)).toBe(true);

        // Edited, not saved: no whole check of this text, so each lens keeps its first stage.
        client.change(list, 2, MOVED);
        const moved = await lenses(client, list);
        expect(moved).toEqual((await fresh(root, list, MOVED, 2)).shown);
        for (const lens of moved!.filter((each) => each.data))
          expect(await resolve(client, lens)).toEqual({ ...lens, command: { title: lens.data!.title, command: '' } });
        // A lens of the version before: its first stage's title, nothing of another text.
        expect(await resolve(client, toResolve[0]!)).toEqual({
          ...toResolve[0],
          command: { title: toResolve[0]!.data!.title, command: '' },
        });
        expect(client.checks(mark).filter((check) => check.stage === 'full')).toHaveLength(1);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('marks'))(
    'places the lenses of a text that starts with a byte order mark, open as a buffer or as the file, and sends no refresh to an editor that does not take it',
    { timeout: compileLimit(16) },
    async () => {
      const root = project('marks');
      const list = join(root, 'src', 'TodoList.tsx');
      const marked = MARK + MOVED;
      const client = new LspClient(root);
      try {
        await client.initialize();
        for (const onDisk of [false, true]) {
          if (onDisk) writeFileSync(list, marked);
          const version = onDisk ? 3 : 1;
          const mark = client.mark;
          if (onDisk)
            client.notifyAll([
              { method: 'textDocument/didClose', params: { textDocument: { uri: uriOf(list) } } },
              LspClient.opening(list, marked, version),
            ]);
          else client.open(list, marked);
          await client.covered('file', uriOf(list), mark);
          const found = await lenses(client, list);
          expect(found).toEqual((await fresh(root, list, marked, version)).shown);
          expect(found!.map((lens) => textAt(marked, lens.range))).toContain('startQuery()');
        }
        // An editor that does not take workspace/codeLens/refresh is not sent one after the whole check.
        const mark = client.mark;
        client.notify('textDocument/didSave', { textDocument: { uri: uriOf(list) } });
        await client.checked('full', mark);
        expect(client.received.slice(mark).some((message) => message.method === 'workspace/codeLens/refresh')).toBe(
          false,
        );
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('requests'))(
    "resolves a lens with no checker request beyond the module's own while no whole check is held, and never starts one",
    { timeout: compileLimit(10) },
    async () => {
      // TodoDetails makes a fragment and starts no operation: its lenses cost nothing past its module stage, and the
      // fragment's second stage (the operations that include it) links the project's operations, about a whole check.
      const file = join(todos, 'src', 'TodoDetails.tsx');
      const text = readFileSync(file, 'utf8');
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
        const ask = (kind: 'lenses' | 'lens', name?: string) =>
          runQuestion(compiler, { type: 'question', id: 0, kind, file, text, ...(name ? { name } : {}) } as Parameters<
            typeof runQuestion
          >[1]).answer;
        job('module');
        const [first] = (ask('lenses') as WireLens[]).filter((lens) => lens.resolvable);
        // The bench's counter wraps the checker's transport: the same object, typed from the compiler's sources.
        const counted = countRequests(compiler as unknown as Parameters<typeof countRequests>[0]);
        const resolved = ask('lens', first!.name) as WireLens;
        expect([...counted.values()].reduce((sum, count) => sum + count, 0)).toBe(0);
        expect(resolved.title).toBe(first!.title);
        expect(compiler.checkedWhole()).toBeUndefined();

        job('full');
        const whole = ask('lens', first!.name) as WireLens;
        const fresh = await Compiler.create({ ...(await loadConfig(todos)), backend }, undefined, { writes: false });
        try {
          expect(whole.title).toBe(resolveLens(fresh, file, first!.name)!.title);
        } finally {
          fresh.close();
        }
        expect(whole.title).not.toBe(first!.title);
      } finally {
        compiler.close();
      }
    },
  );
});
