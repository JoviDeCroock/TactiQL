/**
 * `tactiql lsp --stdio`: the lives of a project's worker and checker, driven over stdio on copies
 * of the todos example. Restarts that come together start one checker; a check that runs when the
 * project restarts or shuts down is cut short, its checker ended; a document opened while its
 * project shuts down gets a new one; a start says when the schema module on disk is out of date. Each test counts the server's child processes (its checkers).
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { generatedFiles, loadConfig, type BackendName } from '@tactiql/compiler';
import { compileLimit } from '../../../vitest.shared.ts';
import { runner } from '../src/runner.ts';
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
  /**
   * The backend each test runs on: one, alternating. Starting, restarting and stopping checkers is the
   * server's, the same for either backend's checker process.
   */
  const backendOf = { restartsTogether: 'typescript', openedWhileShuttingDown: 'tsrs', endsCheck: 'typescript', schemaWarning: 'tsrs' } as const satisfies Record<string, BackendName>;
  /** Whether the test runs on this backend (`backendOf`). */
  const on = (test: keyof typeof backendOf) => backendOf[test] === backend;

  const held = (client: LspClient, stage: string, from: number) =>
    client.next((message) => (message.method === 'tactiql/held' && (message.params as { stage: string }).stage === stage ? message.params as { generation: number } : undefined), from);

  /** Polls the status until a project is in a state (each poll is one round trip). */
  async function until(client: LspClient, test: (status: Status) => boolean): Promise<Status> {
    for (;;) {
      const status = await client.request<Status>('tactiql/status', null);
      if (test(status)) return status;
    }
  }

  it.runIf(on('restartsTogether'))('starts one checker for restarts that come together: two watched files in one notification, two documents opened in one read after a crash', { timeout: compileLimit(8) }, async () => {
    const root = project('single');
    // A config that ends the worker it is loaded in once a file named crash is there.
    rmSync(join(root, 'tactiql.config.json'));
    writeFileSync(join(root, 'tactiql.config.mjs'), [
      "import { existsSync } from 'node:fs';",
      "const crash = new URL('./crash', import.meta.url);",
      'setInterval(() => { if (existsSync(crash)) process.exit(3); }, 10).unref();',
      `export default { schema: 'schema.graphql', output: 'src/graphql.ts', persisted: true, backend: '${backend}' };`,
      '',
    ].join('\n'));
    const item = join(root, 'src', 'TodoItem.tsx');
    const list = join(root, 'src', 'TodoList.tsx');
    const app = join(root, 'src', 'App.tsx');
    const client = new LspClient(root);
    try {
      await client.initialize();
      let mark = client.mark;
      client.open(item);
      await client.covered('file', uriOf(item), mark);
      const { pid: server, projects: [first] } = await client.request<Status>('tactiql/status', null);

      // A checkout changes the schema and the tsconfig: one notification, two restarts asked.
      mark = client.mark;
      client.notify('workspace/didChangeWatchedFiles', { changes: [{ uri: uriOf(join(root, 'schema.graphql')), type: 2 }, { uri: uriOf(join(root, 'tsconfig.json')), type: 2 }] });
      await client.covered('file', uriOf(item), mark);
      const restarted = await client.request<Status>('tactiql/status', null);
      expect(restarted.projects).toEqual([expect.objectContaining({ state: 'ready' })]);
      const second = restarted.projects[0]!.checkerPid;
      expect(second).not.toBe(first!.checkerPid);
      expect(live(server)).toEqual([second]);

      // The worker ends on its own; two documents opened in one read start it again, once.
      writeFileSync(join(root, 'crash'), '');
      await until(client, (status) => status.projects[0]?.state === 'failed');
      rmSync(join(root, 'crash'));
      expect(live(server)).toEqual([]);
      mark = client.mark;
      client.notifyAll([LspClient.opening(list), LspClient.opening(app)]);
      await client.covered('file', uriOf(list), mark);
      await client.covered('file', uriOf(app), mark);
      const revived = await client.request<Status>('tactiql/status', null);
      expect(revived.projects).toEqual([expect.objectContaining({ state: 'ready' })]);
      expect(live(server)).toEqual([revived.projects[0]!.checkerPid]);
    } finally {
      expect(await client.stop()).toBe(0);
    }
  });

  it.runIf(on('openedWhileShuttingDown'))('gives a document opened while its project shuts down a new project, whose diagnostics the old one does not clear', { timeout: compileLimit(8) }, async () => {
    const root = project('reopen');
    const item = join(root, 'src', 'TodoItem.tsx');
    const uri = uriOf(item);
    const client = new LspClient(root);
    try {
      await client.initialize({ closeDelay: 0 });
      let mark = client.mark;
      client.open(item);
      await client.covered('file', uri, mark);
      const { projects: [old] } = await client.request<Status>('tactiql/status', null);

      // Its last document closed: the project shuts down. Opened again before it has stopped.
      client.notify('textDocument/didClose', { textDocument: { uri } });
      await until(client, (status) => status.projects[0]?.state === 'closed');
      mark = client.mark;
      client.open(item, UNCALLED);
      await until(client, (status) => status.stopped.length === 1);
      const status = await client.request<Status>('tactiql/status', null);
      expect(status.stopped).toEqual([expect.objectContaining({ checkerPid: old!.checkerPid })]);
      expect(status.projects).toEqual([expect.objectContaining({ documents: [item] })]);
      expect(status.projects[0]!.state).not.toBe('closed');
      await client.covered('file', uri, mark);
      // The old project cleared what it published when it began to shut down, before the open: every word since is the new one's.
      expect(client.published(uri, mark).map((published) => [published.version, codes(published.diagnostics)])).toEqual([
        [1, ['TACTIQL1002']],
        [1, ['TACTIQL1002']],
      ]);
    } finally {
      expect(await client.stop()).toBe(0);
    }
  });

  it.runIf(on('endsCheck'))('ends a check that runs when the project restarts or shuts down: nothing of it is published, no checker is left', { timeout: compileLimit(4) }, async () => {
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

  it.runIf(on('schemaWarning'))('warns once per start when the schema module on disk is not what codegen writes, and says nothing once it is', { timeout: compileLimit(8) }, async () => {
    const root = project('stale');
    const output = join(root, 'src', 'graphql.ts');
    const generated = generatedFiles(await loadConfig(root)).find((file) => file.path === output)!.code;
    writeFileSync(output, generated.replace('export', '// export'));
    const item = join(root, 'src', 'TodoItem.tsx');
    const client = new LspClient(root);
    const warnings = (from: number) => client.received.slice(from)
      .filter((message) => message.method === 'window/showMessage' && (message.params as { type: number }).type === 2)
      .map((message) => (message.params as { message: string }).message);
    const logged = (from: number) => client.received.slice(from)
      .filter((message) => message.method === 'window/logMessage').map((message) => (message.params as { message: string }).message);
    const restart = async () => {
      const mark = client.mark;
      client.notify('workspace/didChangeWatchedFiles', { changes: [{ uri: uriOf(join(root, 'tsconfig.json')), type: 2 }] });
      await client.covered('file', uriOf(item), mark);
    };
    try {
      await client.initialize();
      let mark = client.mark;
      client.open(item);
      await client.covered('file', uriOf(item), mark);
      const [warning, ...more] = warnings(mark);
      expect(more).toEqual([]);
      expect(warning).toContain('src/graphql.ts');
      expect(warning).toContain(`${runner(root)} codegen`);
      expect(logged(mark)).toContain(warning);

      // Written as codegen writes it (by another program): nothing more is said, nor at the next start.
      mark = client.mark;
      writeFileSync(output, generated);
      client.notify('workspace/didChangeWatchedFiles', { changes: [{ uri: uriOf(output), type: 2 }] });
      await restart();
      expect(warnings(mark)).toEqual([]);

      // Out of date again: the next start says so again, once.
      mark = client.mark;
      writeFileSync(output, '');
      client.notify('workspace/didChangeWatchedFiles', { changes: [{ uri: uriOf(output), type: 2 }] });
      await restart();
      expect(warnings(mark)).toHaveLength(1);
    } finally {
      expect(await client.stop()).toBe(0);
    }
    // The server wrote none of it.
    expect(readFileSync(output, 'utf8')).toBe('');
  });
});
