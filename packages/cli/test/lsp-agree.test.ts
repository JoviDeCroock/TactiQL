/**
 * `tactiql lsp --stdio` publishes what `tactiql check` reports for the same texts once a stage has
 * settled: the cases of the second QA round of the language server, each driven over stdio on a
 * copy of the todos example, on both backends.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { copyTodos, LspClient, todos, uriOf, type Diagnostic } from './lspClient.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-lsp-agree-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const ITEM = readFileSync(join(todos, 'src', 'TodoItem.tsx'), 'utf8');
/** TodoItem reading `avatar` without calling it: TACTIQL1002. */
const UNCALLED = ITEM.replace('user.avatar({ size: 24 })', 'user.avatar');
/** TodoItem casting the user to `any` before the call: TACTIQL1160. */
const CAST = ITEM.replace('user.avatar({ size: 24 })', '(user as any).avatar({ size: 24 })');
const codes = (diagnostics: readonly Diagnostic[]) => diagnostics.map((diagnostic) => diagnostic.code);
const saving = (path: string) => ({ method: 'textDocument/didSave', params: { textDocument: { uri: uriOf(path) } } });
const changing = (path: string, version: number, text: string) =>
  ({ method: 'textDocument/didChange', params: { textDocument: { uri: uriOf(path), version }, contentChanges: [{ text }] } });

describe.each(['typescript', 'tsrs'])('tactiql lsp as tactiql check on %s, once a stage settles', (backend) => {
  const project = (name: string) => copyTodos(join(scratch, `${backend}-${name}`), backend);

  describe('a file saved with no watched change (QA finding 8)', () => {
    it('checks what was saved when the save comes before the change was checked', { timeout: compileLimit(8) }, async () => {
      const root = project('save-first');
      const item = join(root, 'src', 'TodoItem.tsx');
      const client = new LspClient(root);
      try {
        await client.initialize();
        let mark = client.mark;
        client.open(item);
        await client.covered('file', uriOf(item), mark);
        // The editor writes the file and says so, before the change was checked.
        writeFileSync(item, CAST);
        mark = client.mark;
        client.notifyAll([changing(item, 2, CAST), saving(item)]);
        await client.checked('full', mark);
        expect(codes(client.last(uriOf(item), mark).diagnostics)).toEqual(['TACTIQL1160']);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    });

    it('checks what was saved after a save that the checker read the file for, not that earlier text', { timeout: compileLimit(10) }, async () => {
      const root = project('save-again');
      const item = join(root, 'src', 'TodoItem.tsx');
      const client = new LspClient(root);
      try {
        await client.initialize();
        let mark = client.mark;
        client.open(item);
        await client.covered('file', uriOf(item), mark);
        mark = client.mark;
        client.change(item, 2, UNCALLED);
        await client.covered('file', uriOf(item), mark);
        writeFileSync(item, UNCALLED);
        mark = client.mark;
        client.notifyAll([saving(item)]);
        await client.checked('full', mark);
        expect(codes(client.last(uriOf(item), mark).diagnostics)).toEqual(['TACTIQL1002']);
        // Back to what it was, written and saved at once.
        writeFileSync(item, ITEM);
        mark = client.mark;
        client.notifyAll([changing(item, 3, ITEM), saving(item)]);
        await client.checked('full', mark);
        expect(client.last(uriOf(item), mark).diagnostics).toEqual([]);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    });

    it('checks a document opened again and saved at once (QA finding 13)', { timeout: compileLimit(8) }, async () => {
      const root = project('reopen');
      const item = join(root, 'src', 'TodoItem.tsx');
      const client = new LspClient(root);
      try {
        await client.initialize();
        let mark = client.mark;
        client.open(item);
        await client.covered('file', uriOf(item), mark);
        client.notify('textDocument/didClose', { textDocument: { uri: uriOf(item) } });
        mark = client.mark;
        client.notifyAll([LspClient.opening(item, UNCALLED, 1)]);
        writeFileSync(item, UNCALLED);
        client.notifyAll([saving(item)]);
        await client.checked('full', mark);
        expect(codes(client.last(uriOf(item), mark).diagnostics)).toEqual(['TACTIQL1002']);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    });
  });
});
