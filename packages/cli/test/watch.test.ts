/**
 * `tactiql check --watch`: a check when it starts, then one per change, printing what
 * changed; it follows the config file; Ctrl-C ends it with the exit code of the last check.
 * With `--poll` it has no file system events and finds an edit by looking.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, onTestFailed } from 'vitest';
import { compileLimit, lookUntil } from '../../../vitest.shared.ts';
import { linkRuntime } from '../../compiler/test/projectRuntime.ts';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'tactiql.js');
const fixture = join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture');
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-watch-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const BROKEN =
  "import type { User } from './graphql';\n\ndeclare function loadUser(): User;\n\nexport function untraceable() {\n  return loadUser().name;\n}\n";

/** Replaces a file in one step: a write in place empties it first, and a poll in between reports that too. */
function replaceFile(path: string, data: string | Buffer): void {
  const beside = join(scratch, 'replacing');
  writeFileSync(beside, data);
  renameSync(beside, path);
}

/** A watch running in a copy of the fixture, and what it printed. */
function watching(name: string, json: boolean, options: readonly string[] = [], prepare?: (root: string) => void) {
  const root = join(scratch, name);
  cpSync(fixture, root, { recursive: true });
  linkRuntime(root);
  writeFileSync(
    join(root, 'tactiql.config.json'),
    JSON.stringify({ schema: 'schema.graphql', runtime: '@tactiql/runtime', backend: 'typescript' }),
  );
  rmSync(join(root, 'tactiql.config.ts'));
  prepare?.(root);
  const child: ChildProcess = spawn(
    process.execPath,
    [bin, 'check', '--watch', ...(json ? ['--json'] : []), ...options],
    { cwd: root, env: { ...process.env, NO_COLOR: '1' } },
  );
  let stdout = '';
  let stderr = '';
  child.stdout!.on('data', (chunk) => (stdout += chunk));
  child.stderr!.on('data', (chunk) => (stderr += chunk));
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  // The test's own limit can end it inside a wait (each allows 90 s): it says which, and what the watch printed.
  let waiting: { look: string; since: number } | undefined;
  onTestFailed(() => {
    const wait = waiting
      ? `waiting ${Math.round(performance.now() - waiting.since)} ms for ${waiting.look}`
      : 'not waiting';
    console.log(`watch ${name}: ${wait}; exit code ${child.exitCode}\nstdout:\n${stdout}\nstderr:\n${stderr}`);
  });
  /** Waits until the output has what `found` looks for. */
  const until = async <T>(found: () => T | undefined, timeout = 90_000): Promise<T> => {
    waiting = { look: found.toString(), since: performance.now() };
    // lookUntil's rule: it gives up after `timeout` and as many looks every 100 ms, so a stall does not use the wait up.
    const value = await lookUntil(found, (seen) => seen !== undefined || child.exitCode !== null, {
      timeout,
      every: 100,
    });
    waiting = undefined;
    if (value === undefined) {
      const reason = child.exitCode === null ? 'Timed out' : `Watch exited with ${child.exitCode}`;
      throw new Error(`${reason}.\nstdout:\n${stdout}\nstderr:\n${stderr}`);
    }
    return value;
  };
  const lines = () =>
    stdout
      .split('\n')
      .filter(Boolean)
      .map(
        (line) =>
          JSON.parse(line) as Record<string, unknown> & {
            ok: boolean;
            changed: string[];
            diagnostics: { code: string; file: string }[];
          },
      );
  return { root, child, exited, until, lines, output: () => ({ stdout, stderr }) };
}

describe('tactiql check --watch', { timeout: compileLimit(3) }, () => {
  it('--json: one line per check, with what changed; the config followed; Ctrl-C exits with the last state', async () => {
    const watch = watching('json', true);
    try {
      const first = await watch.until(() => watch.lines()[0]);
      expect(first).toMatchObject({
        version: 1,
        ok: true,
        changed: [],
        diagnostics: [],
        durationMs: expect.any(Number),
      });
      const viewer = (line: Record<string, unknown>) =>
        (line.operations as { name: string; file: string; id: string }[]).find(
          (operation) => operation.name === 'queries_viewerQuery',
        );
      expect(viewer(first)).toMatchObject({ file: 'src/queries.ts' });

      // Events that change nothing, as the copy's own arrive late on a busy machine: a module, the config and the
      // tsconfig saved with the same bytes, the directory touched. No check, no line: what `changed` lists differs
      // from what the last check read.
      for (const file of ['src/queries.ts', 'tactiql.config.json', 'tsconfig.json'])
        writeFileSync(join(watch.root, file), readFileSync(join(watch.root, file)));
      const now = new Date();
      utimesSync(join(watch.root, 'src'), now, now);
      writeFileSync(join(watch.root, 'src', 'broken.ts'), BROKEN);
      const at = await watch.until(() => {
        const index = watch.lines().findIndex((line) => !line.ok);
        return index < 0 ? undefined : index;
      });
      // The next line after the first, of the one file that changed.
      expect(at).toBe(1);
      const broken = watch.lines()[at]!;
      expect(broken.changed).toEqual(['src/broken.ts']);
      expect(broken.diagnostics).toEqual([expect.objectContaining({ code: 'TACTIQL1001', file: 'src/broken.ts' })]);
      // Lines added above it: its place is the one it has now.
      replaceFile(join(watch.root, 'src', 'broken.ts'), `// One.\n// Two.\n${BROKEN}`);
      const moved = await watch.until(() => watch.lines()[at + 1]);
      const startOf = (line: Record<string, unknown>) =>
        (line.diagnostics as { range: { start: { line: number; column: number } } }[])[0]!.range.start;
      expect([startOf(broken), startOf(moved)]).toMatchObject([
        { line: 6, column: 10 },
        { line: 8, column: 10 },
      ]);

      // A config that does not load: the last one stays, and the line says why.
      const config = join(watch.root, 'tactiql.config.json');
      const good = readFileSync(config, 'utf8');
      writeFileSync(config, '{ "schema": ');
      const failed = await watch.until(() => watch.lines().find((line) => line.configError));
      expect(failed.configError).toContain('could not be loaded');
      expect(failed.changed).toEqual(['tactiql.config.json']);
      // The new config names a schema that has not been generated yet.
      // Creating it alone must retry the config. keyFields: false leaves id out.
      writeFileSync(config, JSON.stringify({ ...JSON.parse(good), schema: 'next.graphql', keyFields: false }));
      const waiting = await watch.until(() =>
        watch.lines().find((line) => String(line.configError).includes('next.graphql')),
      );
      expect(viewer(waiting)!.id).toBe(viewer(first)!.id);
      writeFileSync(join(watch.root, 'next.graphql'), readFileSync(join(watch.root, 'schema.graphql')));
      const followed = await watch.until(() =>
        watch.lines().find((line) => line.changed.includes('next.graphql') && !line.configError),
      );
      expect(viewer(followed)!.id).not.toBe(viewer(first)!.id);

      watch.child.kill('SIGINT');
      // The last check had an error.
      expect(await watch.exited).toBe(1);
      expect(watch.output().stderr).toBe('');
    } finally {
      watch.child.kill('SIGKILL');
    }
  });

  it('--poll: no file system event at all, and an edit of a module it never heard of is checked', async () => {
    const watch = watching('poll', true, ['--poll', '100']);
    try {
      const first = await watch.until(() => watch.lines()[0]);
      expect(first).toMatchObject({ ok: true, changed: [] });
      // A save of the same bytes: its time changes, what it holds does not. No line.
      const contact = join(watch.root, 'src', 'contact.ts');
      replaceFile(contact, readFileSync(contact));
      // An existing module edited: only its time says so.
      replaceFile(contact, BROKEN);
      const at = await watch.until(() => {
        const index = watch.lines().findIndex((line) => !line.ok);
        return index < 0 ? undefined : index;
      });
      expect(at).toBe(1);
      expect(watch.lines()[at]).toMatchObject({
        changed: ['src/contact.ts'],
        diagnostics: [expect.objectContaining({ code: 'TACTIQL1001', file: 'src/contact.ts' })],
      });
      // The schema is briefly incomplete while a tool replaces it. Even after
      // a successful check, a failed reload used to escape the poll callback.
      const schema = join(watch.root, 'schema.graphql');
      const original = readFileSync(schema);
      writeFileSync(schema, 'type Query {');
      const failed = await watch.until(() => watch.lines()[at + 1]);
      expect(failed).toMatchObject({
        version: 1,
        ok: false,
        changed: ['schema.graphql'],
        operations: [],
        error: expect.stringContaining('not GraphQL SDL'),
        diagnostics: [expect.objectContaining({ code: 'config', severity: 'error' })],
      });
      // An edit made while the schema was unreadable reaches the next check.
      rmSync(contact);
      writeFileSync(schema, original);
      const fixed = await watch.until(() => watch.lines()[at + 2]);
      expect(fixed).toMatchObject({ ok: true, diagnostics: [] });
      expect(fixed.changed).toEqual(expect.arrayContaining(['src/contact.ts', 'schema.graphql']));
      expect(fixed.operations).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: 'queries_viewerQuery' })]),
      );
      // Replacing a config can take two polls. While it's gone the old
      // operations are available, but this is not a successful check.
      const config = join(watch.root, 'tactiql.config.json');
      const good = readFileSync(config);
      rmSync(config);
      const removed = await watch.until(() => watch.lines()[at + 3]);
      expect(removed).toMatchObject({
        ok: false,
        configError: expect.stringContaining('tactiql.config.json'),
        operations: fixed.operations,
      });
      writeFileSync(config, good);
      const restored = await watch.until(() => watch.lines()[at + 4]);
      expect(restored).toMatchObject({ ok: true, changed: ['tactiql.config.json'], operations: fixed.operations });
      rmSync(schema);
      const missing = await watch.until(() => watch.lines()[at + 5]);
      expect(missing).toMatchObject({
        ok: false,
        operations: [],
        error: expect.stringContaining('cannot read the schema file'),
      });
      watch.child.kill('SIGINT');
      expect(await watch.exited).toBe(1);
      expect(watch.output().stderr).toBe('');
    } finally {
      watch.child.kill('SIGKILL');
    }
  });

  it('prints what changed and a summary line; exits 0 when the last check had no errors', async () => {
    const saved = new Date('2024-01-02T03:04:05Z');
    const good = JSON.stringify({ schema: 'schema.graphql' });
    const watch = watching('human', false, [], (root) => {
      const config = join(root, 'tactiql.config.json');
      writeFileSync(config, good.slice(0, -1) + ' ');
      utimesSync(config, saved, saved);
      rmSync(join(root, 'schema.graphql'));
    });
    try {
      await watch.until(() => (/could not be loaded/.test(watch.output().stderr) ? true : undefined));
      const config = join(watch.root, 'tactiql.config.json');
      writeFileSync(config + '.new', good);
      utimesSync(config + '.new', saved, saved);
      renameSync(config + '.new', config);
      await watch.until(() => (/cannot read the schema file/.test(watch.output().stderr) ? true : undefined));
      writeFileSync(join(watch.root, 'schema.graphql'), readFileSync(join(fixture, 'schema.graphql')));
      await watch.until(() => (/schema\.graphql changed: 0 error\(s\)/.test(watch.output().stderr) ? true : undefined));
      writeFileSync(join(watch.root, 'src', 'broken.ts'), BROKEN);
      await watch.until(() => (/src\/broken\.ts changed: 1 error\(s\)/.test(watch.output().stderr) ? true : undefined));
      expect(watch.output().stderr).toContain('error TACTIQL1001');
      rmSync(join(watch.root, 'src', 'broken.ts'));
      await watch.until(() => (/src\/broken\.ts: no problems now/.test(watch.output().stderr) ? true : undefined));
      watch.child.kill('SIGINT');
      expect(await watch.exited).toBe(0);
    } finally {
      watch.child.kill('SIGKILL');
    }
  });
});
