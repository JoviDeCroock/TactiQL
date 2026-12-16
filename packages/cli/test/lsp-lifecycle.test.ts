/**
 * `tactiql lsp --stdio`: the lives of a project's worker and checker, driven over stdio on copies
 * of the todos example. Restarts that come together start one checker; a check that runs when the
 * project restarts or shuts down is cut short, its checker ended; a document opened while its
 * project shuts down gets a new one. Each test counts the server's child processes (its checkers).
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { childrenOf, copyTodos, LspClient, todos, uriOf, type Diagnostic } from './lspClient.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-lsp-life-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const ITEM = readFileSync(join(todos, 'src', 'TodoItem.tsx'), 'utf8');
const UNCALLED = ITEM.replace('user.avatar({ size: 24 })', 'user.avatar');

const codes = (diagnostics: readonly Diagnostic[]) => diagnostics.map((diagnostic) => diagnostic.code);

interface ProjectStatus {
  configFile: string;
  state: string;
  checkerPid: number | undefined;
  interrupted: number;
  documents: string[];
}
interface Status {
  projects: ProjectStatus[];
  stopped: ProjectStatus[];
  pid: number;
}

/** The checkers of a server that still run (an ended one not yet reaped is not counted). */
const live = (pid: number) => childrenOf(pid).filter((child) => !child.stat.startsWith('Z')).map((child) => child.pid);

describe.each(['typescript', 'tsrs'])('the checkers of tactiql lsp on %s', (backend) => {
  const project = (name: string) => copyTodos(join(scratch, `${backend}-${name}`), backend);

  const held = (client: LspClient, stage: string, from: number) =>
    client.next((message) => (message.method === 'tactiql/held' && (message.params as { stage: string }).stage === stage ? message.params as { generation: number } : undefined), from);

  /** Polls the status until a project is in a state (each poll is one round trip). */
  async function until(client: LspClient, test: (status: Status) => boolean): Promise<Status> {
    for (;;) {
      const status = await client.request<Status>('tactiql/status', null);
      if (test(status)) return status;
    }
  }

  it('ends a check that runs when the project restarts or shuts down: nothing of it is published, no checker is left', { timeout: compileLimit(4) }, async () => {
    const root = project('cut');
    const item = join(root, 'src', 'TodoItem.tsx');
    const uri = uriOf(item);
    const client = new LspClient(root);
    let server: number | undefined;
    try {
      await client.initialize({ holdJobs: true });
      let mark = client.mark;
      client.open(item);
      await held(client, 'module', mark);
      await client.request('tactiql/release', null);
      await held(client, 'file', mark);
      const before = await client.request<Status>('tactiql/status', null);
      server = before.pid;
      const [first] = before.projects.map((each) => each.checkerPid);

      // The file check runs; the tsconfig changes under it.
      mark = client.mark;
      expect(await client.request('tactiql/release', null)).toBe(1);
      client.notify('workspace/didChangeWatchedFiles', { changes: [{ uri: uriOf(join(root, 'tsconfig.json')), type: 2 }] });
      await held(client, 'module', mark);
      const after = await client.request<Status>('tactiql/status', null);
      expect(after.projects).toEqual([expect.objectContaining({ state: 'ready', interrupted: 1 })]);
      const second = after.projects[0]!.checkerPid;
      expect(second).not.toBe(first);
      expect(live(server)).toEqual([second]);
      // The check that was cut short said nothing, not even that it was dropped.
      expect(client.checks(mark)).toEqual([]);
      expect(client.published(uri, mark)).toEqual([]);

      await client.request('tactiql/release', null);
      await held(client, 'file', mark);
      expect(await client.request('tactiql/release', null)).toBe(1);
      // Shut down while the file check runs: no checker of the server is left, not even one that was not reaped.
      await client.request('shutdown', null);
      expect(childrenOf(server)).toEqual([]);
      client.notify('exit', null);
      expect(await client.exited).toBe(0);
    } finally {
      await client.stop();
    }
  });
});
