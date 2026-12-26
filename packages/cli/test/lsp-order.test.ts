/**
 * What the worker of `tactiql lsp --stdio` is given when it is free: the module stage of what was typed
 * before a question that waits, a question only while it is of the text the document has, at most one
 * question waiting of each kind and document (a newer one replaces it), and none that the editor
 * cancelled (`$/cancelRequest`) before it was asked; a check that a change makes stale stops, and the
 * change's module stage runs next. Jobs wait for `tactiql/release` (`holdJobs`), so
 * the order is what the server decides; on a copy of the todos example, on the backends `backendOf` names.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BackendName } from '@tactiql/compiler';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { copyTodos, freshDiagnostics, LspClient, positionAt, releaseUntil, todos, uriOf } from './lspClient.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-lsp-order-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const ITEM = readFileSync(join(todos, 'src', 'TodoItem.tsx'), 'utf8');
const LIST = readFileSync(join(todos, 'src', 'TodoList.tsx'), 'utf8');
const REQUEST_CANCELLED = -32800;
/** TodoItem reading `avatar` without calling it: TACTIQL1002. */
const UNCALLED = ITEM.replace('user.avatar({ size: 24 })', 'user.avatar');

type Status = { projects: { asked: number; answered: number }[] };

describe.each(['typescript', 'tsrs'])('the order of jobs and questions in tactiql lsp on %s', (backend) => {
  const project = (name: string) => copyTodos(join(scratch, `${backend}-${name}`), backend);
  /**
   * The backend each test runs on: one, alternating. The order of jobs and questions is the server's
   * schedule, the same whatever checker answers.
   */
  const backendOf = {
    moduleFirst: 'tsrs',
    staleVersion: 'typescript',
    cancelled: 'tsrs',
    givesWay: 'typescript',
    savedThenTyped: 'tsrs',
    runsToItsEnd: 'typescript',
  } as const satisfies Record<string, BackendName>;
  /** Whether the test runs on this backend (`backendOf`). */
  const on = (test: keyof typeof backendOf) => backendOf[test] === backend;
  const held = (client: LspClient, from: number) =>
    client.next(
      (message) => (message.method === 'tactiql/held' ? (message.params as { stage: string }) : undefined),
      from,
    );
  /** A server whose jobs each wait for `tactiql/release`, with TodoItem and TodoList open and checked. */
  const started = async (name: string) => {
    const root = project(name);
    const item = join(root, 'src', 'TodoItem.tsx');
    const list = join(root, 'src', 'TodoList.tsx');
    const client = new LspClient(root);
    await client.initialize({ holdJobs: true });
    let mark = client.mark;
    client.notifyAll([LspClient.opening(item), LspClient.opening(list)]);
    // Their module stage, then the stage that links them.
    await held(client, mark);
    mark = client.mark;
    await client.request('tactiql/release', null);
    await held(client, mark);
    mark = client.mark;
    await client.request('tactiql/release', null);
    await client.covered('file', uriOf(item), mark);
    return { client, item, list };
  };
  const asked = async (client: LspClient) => (await client.request<Status>('tactiql/status', null)).projects[0]!.asked;
  const counts = async (client: LspClient) => {
    const { asked, answered } = (await client.request<Status>('tactiql/status', null)).projects[0]!;
    return { asked, answered };
  };
  const hoverAt = (client: LspClient, file: string, text: string, at: string) =>
    client.requestRaw('textDocument/hover', {
      textDocument: { uri: uriOf(file) },
      position: positionAt(text, text.indexOf(at) + 2),
    });

  it.runIf(on('givesWay'))(
    "stops a whole check that a change makes stale: nothing of it is published, the change's module stage runs next, and what settles is a fresh compiler's",
    { timeout: compileLimit(12) },
    async () => {
      const { client, item } = await started('gives-way');
      const uri = uriOf(item);
      try {
        // Saved: the file stage, then the whole check (held).
        let mark = client.mark;
        client.notify('textDocument/didSave', { textDocument: { uri } });
        expect((await held(client, mark)).stage).toBe('file');
        mark = client.mark;
        await client.request('tactiql/release', null);
        expect((await held(client, mark)).stage).toBe('full');
        // The whole check starts, and a change comes in the same read: the server has newer text before the check asks.
        mark = client.mark;
        await client.requestThen('tactiql/release', null, [
          {
            method: 'textDocument/didChange',
            params: { textDocument: { uri, version: 2 }, contentChanges: [{ text: UNCALLED }] },
          },
        ]);
        await releaseUntil(client, 'full', mark);
        expect(client.checks(mark).map((check) => [check.stage, check.dropped, check.cancelled])).toEqual([
          ['full', true, true],
          ['module', false, false],
          ['file', false, false],
          ['full', false, false],
        ]);
        expect(client.checks(mark)[0]!.uris).toEqual([]);
        const published = client.last(uri, mark).diagnostics.map(({ code, range }) => ({ code, range }));
        expect(published.map((diagnostic) => diagnostic.code)).toEqual(['TACTIQL1002']);
        expect(published).toEqual(await freshDiagnostics(join(item, '..', '..'), item, UNCALLED));
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('savedThenTyped'))(
    'sends what is typed after a save before the next job as the buffer, not the file the save had the checker read again',
    { timeout: compileLimit(12) },
    async () => {
      const { client, item } = await started('saved-then-typed');
      const uri = uriOf(item);
      const SAVED = `${ITEM}\n// saved\n`;
      const change = (version: number, text: string) => ({
        textDocument: { uri, version },
        contentChanges: [{ text }],
      });
      try {
        // The change's module stage is held: the worker is busy while the file is saved and typed in again.
        let mark = client.mark;
        client.notify('textDocument/didChange', change(2, SAVED));
        expect((await held(client, mark)).stage).toBe('module');
        writeFileSync(item, SAVED);
        mark = client.mark;
        await client.requestThen('tactiql/release', null, [
          { method: 'textDocument/didSave', params: { textDocument: { uri } } },
          { method: 'textDocument/didChange', params: change(3, UNCALLED) },
        ]);
        await releaseUntil(client, 'full', mark);
        const published = client.last(uri, mark).diagnostics.map(({ code, range }) => ({ code, range }));
        expect(published.map((diagnostic) => diagnostic.code)).toEqual(['TACTIQL1002']);
        expect(published).toEqual(await freshDiagnostics(join(item, '..', '..'), item, UNCALLED));
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('moduleFirst'))(
    'runs the module stage of what was typed before a question that waits, and the question after it',
    { timeout: compileLimit(12) },
    async () => {
      const { client, item, list } = await started('module-first');
      try {
        // A job runs (held): TodoItem typed in, its module stage.
        let mark = client.mark;
        client.change(item, 2, `${ITEM}\n// typed\n`);
        expect((await held(client, mark)).stage).toBe('module');
        // A hover of TodoList waits for the worker; TodoItem is typed in again, and saved (its module stage due now).
        const hover = hoverAt(client, list, LIST, 'todos');
        client.change(item, 3, `${ITEM}\n// typed again\n`);
        client.notify('textDocument/didSave', { textDocument: { uri: uriOf(item) } });
        const before = await asked(client);
        mark = client.mark;
        await client.request('tactiql/release', null);
        // The worker is free: the module stage of version 3 first, the hover not asked yet.
        expect((await held(client, mark)).stage).toBe('module');
        expect(await asked(client)).toBe(before);
        mark = client.mark;
        await client.request('tactiql/release', null);
        expect((await hover.reply).error).toBeUndefined();
        expect(await asked(client)).toBe(before + 1);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('runsToItsEnd'))(
    'lets find references the worker answers run to its end before the module stage of what is typed meanwhile in another document, then asks it once more in the new texts',
    { timeout: compileLimit(12) },
    async () => {
      const { client, item, list } = await started('runs-to-end');
      try {
        // The whole check of these texts: find references is asked of the worker at once.
        let mark = client.mark;
        client.notify('textDocument/didSave', { textDocument: { uri: uriOf(item) } });
        await releaseUntil(client, 'full', mark);
        const before = await counts(client);
        const MOVED = `// a line above\n${ITEM}`;
        mark = client.mark;
        // Asked of User.name in TodoList; TodoItem, which reads it too, moves its read after the question is asked, before its answer comes.
        const answer = client.requestThen<{ uri: string; range: { start: unknown } }[] | null>(
          'textDocument/references',
          {
            textDocument: { uri: uriOf(list) },
            position: positionAt(LIST, LIST.indexOf('viewer.name') + 'viewer.'.length),
            context: { includeDeclaration: false },
          },
          [
            {
              method: 'textDocument/didChange',
              params: { textDocument: { uri: uriOf(item), version: 2 }, contentChanges: [{ text: MOVED }] },
            },
          ],
        );
        // The first job after it, held: the question was answered before it was given.
        expect((await held(client, mark)).stage).toBe('module');
        expect(await counts(client)).toEqual({ asked: before.asked + 1, answered: before.answered + 1 });
        // Asked once more, after the whole check of the new texts.
        let replied = false;
        void answer.then(() => (replied = true));
        mark = client.mark;
        await client.request('tactiql/release', null);
        expect((await held(client, mark)).stage).toBe('full');
        expect(replied).toBe(false);
        await client.request('tactiql/release', null);
        const found = await answer;
        expect(
          found!.filter((location) => location.uri === uriOf(item)).map((location) => location.range.start),
        ).toEqual([positionAt(MOVED, MOVED.indexOf('user.name'))]);
        expect(await counts(client)).toEqual({ asked: before.asked + 2, answered: before.answered + 2 });
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('staleVersion'))(
    "answers a question of a version no longer the document's with null without asking the worker, also find references",
    { timeout: compileLimit(12) },
    async () => {
      const { client, item } = await started('stale');
      try {
        const mark = client.mark;
        client.change(item, 2, `${ITEM}\n// typed\n`);
        await held(client, mark);
        const before = await asked(client);
        const MOVED = `// a line above\n${ITEM}`;
        const references = client.requestRaw('textDocument/references', {
          textDocument: { uri: uriOf(item) },
          position: positionAt(ITEM, ITEM.indexOf('user.name') + 5),
          context: { includeDeclaration: false },
        });
        const hover = hoverAt(client, item, ITEM, 'user.name');
        client.change(item, 3, MOVED);
        expect(await references.reply).toEqual(expect.objectContaining({ result: null }));
        expect(await hover.reply).toEqual(expect.objectContaining({ result: null }));
        expect(await asked(client)).toBe(before);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('cancelled'))(
    'answers a question cancelled, or replaced by a newer one of its kind and document, before the worker was asked, as cancelled, and never asks it',
    { timeout: compileLimit(12) },
    async () => {
      const { client, item, list } = await started('cancel');
      try {
        let mark = client.mark;
        client.change(item, 2, `${ITEM}\n// typed\n`);
        await held(client, mark);
        const before = await asked(client);
        // Cancelled while it waits.
        const cancelled = hoverAt(client, list, LIST, 'todos');
        client.notify('$/cancelRequest', { id: cancelled.id });
        expect((await cancelled.reply).error?.code).toBe(REQUEST_CANCELLED);
        // Replaced: two hovers of TodoList, then references of it (another kind) that stay.
        const first = hoverAt(client, list, LIST, 'todos');
        const second = hoverAt(client, list, LIST, 'todos');
        const references = client.requestRaw('textDocument/references', {
          textDocument: { uri: uriOf(list) },
          position: positionAt(LIST, LIST.indexOf('todos') + 2),
          context: { includeDeclaration: false },
        });
        expect((await first.reply).error?.code).toBe(REQUEST_CANCELLED);
        mark = client.mark;
        await client.request('tactiql/release', null);
        expect((await second.reply).error).toBeUndefined();
        // Find references waits for the whole check of the texts (asked for now), held, which runs in place of the file stage.
        const answered = references.reply.then((reply) => reply);
        let replied = false;
        void answered.then(() => (replied = true));
        expect((await held(client, mark)).stage).toBe('full');
        expect(replied).toBe(false);
        mark = client.mark;
        await client.request('tactiql/release', null);
        expect((await answered).error).toBeUndefined();
        expect(await asked(client)).toBe(before + 2);
        // The whole check covered the file stage: none waits, and the next job is the module stage of what is typed next.
        client.change(item, 3, `${ITEM}\n// typed again\n`);
        expect((await held(client, mark)).stage).toBe('module');
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );
});
