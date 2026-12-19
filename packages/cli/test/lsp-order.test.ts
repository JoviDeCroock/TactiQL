/**
 * What the worker of `tactiql lsp --stdio` is given when it is free: the module stage of what was typed
 * before a question that waits, a question only while it is of the text the document has, at most one
 * question waiting of each kind and document (a newer one replaces it), and none that the editor
 * cancelled (`$/cancelRequest`) before it was asked. Jobs wait for `tactiql/release` (`holdJobs`), so
 * the order is what the server decides; on a copy of the todos example, on the backends `backendOf` names.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BackendName } from '@tactiql/compiler';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { copyTodos, LspClient, positionAt, todos, uriOf } from './lspClient.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-lsp-order-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const ITEM = readFileSync(join(todos, 'src', 'TodoItem.tsx'), 'utf8');
const LIST = readFileSync(join(todos, 'src', 'TodoList.tsx'), 'utf8');
const REQUEST_CANCELLED = -32800;

type Status = { projects: { asked: number }[] };

describe.each(['typescript', 'tsrs'])('the order of jobs and questions in tactiql lsp on %s', (backend) => {
  const project = (name: string) => copyTodos(join(scratch, `${backend}-${name}`), backend);
  /**
   * The backend each test runs on: one, alternating. The order of jobs and questions is the server's
   * schedule, the same whatever checker answers.
   */
  const backendOf = { moduleFirst: 'tsrs', staleVersion: 'typescript', cancelled: 'tsrs' } as const satisfies Record<string, BackendName>;
  /** Whether the test runs on this backend (`backendOf`). */
  const on = (test: keyof typeof backendOf) => backendOf[test] === backend;
  const held = (client: LspClient, from: number) => client.next((message) => (message.method === 'tactiql/held' ? message.params as { stage: string } : undefined), from);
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
  const hoverAt = (client: LspClient, file: string, text: string, at: string) =>
    client.requestRaw('textDocument/hover', { textDocument: { uri: uriOf(file) }, position: positionAt(text, text.indexOf(at) + 2) });

  it.runIf(on('moduleFirst'))('runs the module stage of what was typed before a question that waits, and the question after it', { timeout: compileLimit(12) }, async () => {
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
  });

  it.runIf(on('staleVersion'))('answers a question of a version no longer the document\'s with null without asking the worker, also find references', { timeout: compileLimit(12) }, async () => {
    const { client, item } = await started('stale');
    try {
      const mark = client.mark;
      client.change(item, 2, `${ITEM}\n// typed\n`);
      await held(client, mark);
      const before = await asked(client);
      const MOVED = `// a line above\n${ITEM}`;
      const references = client.requestRaw('textDocument/references', { textDocument: { uri: uriOf(item) }, position: positionAt(ITEM, ITEM.indexOf('user.name') + 5), context: { includeDeclaration: false } });
      const hover = hoverAt(client, item, ITEM, 'user.name');
      client.change(item, 3, MOVED);
      expect(await references.reply).toEqual(expect.objectContaining({ result: null }));
      expect(await hover.reply).toEqual(expect.objectContaining({ result: null }));
      expect(await asked(client)).toBe(before);
    } finally {
      expect(await client.stop()).toBe(0);
    }
  });

  it.runIf(on('cancelled'))('answers a question cancelled, or replaced by a newer one of its kind and document, before the worker was asked, as cancelled, and never asks it', { timeout: compileLimit(12) }, async () => {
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
      const references = client.requestRaw('textDocument/references', { textDocument: { uri: uriOf(list) }, position: positionAt(LIST, LIST.indexOf('todos') + 2), context: { includeDeclaration: false } });
      expect((await first.reply).error?.code).toBe(REQUEST_CANCELLED);
      mark = client.mark;
      await client.request('tactiql/release', null);
      expect((await second.reply).error).toBeUndefined();
      // Find references waits for the whole check of the texts (asked for now): the file stage, then the whole check, each held.
      const answered = references.reply.then((reply) => reply);
      let replied = false;
      void answered.then(() => (replied = true));
      for (const stage of ['file', 'full']) {
        expect((await held(client, mark)).stage).toBe(stage);
        expect(replied).toBe(false);
        mark = client.mark;
        await client.request('tactiql/release', null);
      }
      expect((await answered).error).toBeUndefined();
      expect(await asked(client)).toBe(before + 2);
    } finally {
      expect(await client.stop()).toBe(0);
    }
  });
});
