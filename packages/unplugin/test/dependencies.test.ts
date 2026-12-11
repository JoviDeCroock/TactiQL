/**
 * Builds that reuse what they transformed before (Rollup's and Rolldown's watch mode,
 * esbuild's `rebuild()`) and files a module's output depends on although no read names
 * them: a constant a key is, an interface a helper takes, a `Pick<>` alias, a
 * re-exported constant argument, a union of field names; and modules that appear in the
 * project or leave it without being imported by the bundle (see the Vite plugin's
 * `deps.ts`, whose project these tests share).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import * as esbuild from 'esbuild';
import { watch as rolldownWatch } from 'rolldown';
import type { Plugin as RollupPlugin } from 'rollup';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '@nogql/compiler';
import nogqlEsbuild from '../src/esbuild.ts';
import nogqlRolldown from '../src/rolldown.ts';
import nogqlRollup from '../src/rollup.ts';
import { depsProject, describeFailure, documentsIn, eventually, holds, membershipSteps, scratch, typeSteps } from '../../vite-plugin/test/deps.ts';
import { POLL, rolldownWatch as rolldownPolling, rollupWatch as rollupPolling, touch } from '../../vite-plugin/test/watching.ts';

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const require = createRequire(import.meta.url);
/**
 * Rollup through CommonJS: its watcher then uses the chokidar `dist/shared/index.js` exports
 * (the ES build bundles a copy of its own), whose watchers this file follows, so a step that
 * gets no build can say what the watcher saw.
 */
const { watch: rollupWatch } = require('rollup') as typeof import('rollup');
interface ChokidarWatcher {
  add(paths: string | readonly string[]): ChokidarWatcher;
  on(event: 'all', listener: (event: string, path: string) => void): ChokidarWatcher;
  getWatched(): Record<string, string[]>;
}
const { chokidar } = require(join(dirname(require.resolve('rollup')), 'shared', 'index.js')) as { chokidar: { watch(paths: unknown, options?: unknown): ChokidarWatcher } };
/** The chokidar watchers Rollup made here, where what they report goes, and a hook on each add() Rollup makes. */
const rollupFiles: { watchers: ChokidarWatcher[]; note?: (line: string) => void; adding?: (paths: string | readonly string[]) => void } = { watchers: [] };
const chokidarWatch = chokidar.watch;
chokidar.watch = (paths, options) => {
  const watcher = chokidarWatch(paths, options);
  rollupFiles.watchers.push(watcher);
  watcher.on('all', (event, path) => rollupFiles.note?.(`chokidar ${event} ${path}`));
  const add = watcher.add.bind(watcher);
  watcher.add = (paths) => {
    rollupFiles.adding?.(paths);
    return add(paths);
  };
  return watcher;
};
/** Whether one of Rollup's chokidar watchers has the file in its set. */
const watchedByRollup = (file: string) => rollupFiles.watchers.some((watcher) => (watcher.getWatched()[dirname(file)] ?? []).includes(basename(file)));

const steps = [...typeSteps, ...membershipSteps];
const entries = ['queries', 'provider', 'list', 'contact', 'reader', 'badge'];
const files: Record<string, string> = { queries: 'queries.ts', provider: 'provider.tsx', list: 'list.ts', contact: 'contact.ts', reader: 'reader.tsx', badge: 'badge.ts' };
const external = (id: string) => !id.startsWith('.') && !id.startsWith('/') && !id.startsWith('\0');

/** Rollup reads neither TypeScript nor imports without extensions. */
const typescript: RollupPlugin = {
  name: 'typescript',
  resolveId(source, importer) {
    if (!importer || !source.startsWith('.')) return null;
    const base = join(dirname(importer), source);
    return ['.ts', '.tsx', '.js'].map((extension) => base + extension).find((file) => existsSync(file)) ?? null;
  },
  transform(code, id) {
    if (!/\.tsx?$/.test(id)) return null;
    const result = esbuild.transformSync(code, { loader: id.endsWith('.tsx') ? 'tsx' : 'ts', jsx: 'automatic', format: 'esm', sourcemap: true });
    return { code: result.code, map: result.map };
  },
};

/** Watcher events of Rollup and Rolldown. */
interface Watcher {
  on(event: 'event', listener: (event: { code: string; error?: unknown; result?: { close(): Promise<void> | void } }) => void): unknown;
  on(event: 'change', listener: (id: string) => void): unknown;
  close(): Promise<void> | void;
}

/**
 * The code of the last build, the error of the watcher, whether it is between builds, the
 * files the watcher said changed and how many changes it reported, how many it had
 * reported when the last build started (that build read every file changed by then), and
 * the builds that ended: how many changes each had read and its code; and what the
 * watcher did, by time, for a failure's message.
 */
interface State {
  code: string;
  failure: unknown;
  idle: boolean;
  changed: Set<string>;
  changes: number;
  started: number;
  builds: { started: number; code: string }[];
  trace: string[];
}

const newState = (): State => ({ code: '', failure: undefined, idle: false, changed: new Set(), changes: 0, started: 0, builds: [], trace: [] });
const started = Date.now();
const note = (state: State, line: string) => state.trace.push(`${Date.now() - started} ms ${line}`);

function listen(watcher: Watcher, state: State): void {
  rollupFiles.note = (line) => note(state, line);
  watcher.on('event', (event) => {
    if (event.code !== 'BUNDLE_END') note(state, event.code);
    if (event.code === 'START') (state.idle = false), (state.started = state.changes);
    if (event.code === 'END') (state.idle = true), state.builds.push({ started: state.started, code: state.code });
    if (event.code === 'ERROR') state.failure = event.error;
    void event.result?.close();
  });
  watcher.on('change', (id) => {
    note(state, `change ${id}`);
    state.changed.add(id);
    state.changes++;
  });
}

/** The time of each file of the project. */
function stamps(root: string): Map<string, number> {
  return new Map(sources(root).map((file) => [file, statSync(file).mtimeMs]));
}

/** The files of the project, as the watcher names them. */
function sources(root: string): string[] {
  const src = join(root, 'src');
  return readdirSync(src).map((name) => join(src, name));
}

/**
 * Waits until the watcher watches every file of the project: writes each again, as it is,
 * until the watcher reports it, then waits for the build that follows. Rollup's watcher
 * (chokidar) adds the files of a build after the build ends, Rolldown's soon after: an edit
 * before that goes unseen. And a file event of the copy the project was made from can come
 * late, once the watcher runs, and start a build of its own.
 */
async function watching(root: string, state: State): Promise<void> {
  const files = sources(root);
  state.changed.clear();
  const seen = () => !!state.failure || files.every((file) => state.changed.has(file));
  while (!seen()) {
    for (const file of files) if (!state.changed.has(file)) writeFileSync(file, readFileSync(file));
    await eventually(seen, 250);
  }
  const changes = state.changes;
  expect(await eventually(() => !!state.failure || (state.started >= changes && state.idle))).toBe(true);
}

function capture(state: State) {
  return {
    name: 'capture',
    generateBundle(_: unknown, bundle: Record<string, { type: string; code?: string }>) {
      state.code = Object.values(bundle).map((chunk) => chunk.code ?? '').join('\n');
    },
  };
}

/**
 * Applies each step, once the watcher watches the files, and waits for the first build
 * that read the files after a change it reported since: that build has the document the
 * step expects, not a later one. A step whose document stays the same (`same`) waits for
 * its build too, so the next step does not land in the middle of it.
 *
 * `rollup`: Rollup adds its watched directories to chokidar again after every build, and
 * chokidar takes a file it finds then as there from the start: a module a step creates at
 * that moment is in the watcher's set and reported by no event (Rollup's own gap, see
 * `a module created as Rollup adds src again`). Touching the directory does not help (it
 * reads it again, and the file is already in its list), so the step does what a user would
 * next: saves the file again, and the build after that is the one it checks.
 */
async function watches(root: string, state: State, rollup = false): Promise<void> {
  expect(await eventually(() => state.idle || !!state.failure, 60_000)).toBe(true);
  for (const step of steps) {
    await watching(root, state);
    if (state.failure) throw state.failure;
    let changes = state.changes;
    const traced = state.trace.length;
    const before = stamps(root);
    step.apply(root);
    const after = stamps(root);
    const created = [...after.keys()].filter((file) => !before.has(file));
    const reported = (file: string) => state.trace.slice(traced).some((line) => line.endsWith(` ${file}`));
    const saved: string[] = [];
    if (rollup) {
      for (const file of created) {
        expect(await eventually(() => reported(file) || watchedByRollup(file)), `${basename(file)} in Rollup's watcher`).toBe(true);
        if (reported(file)) continue;
        changes = state.changes;
        writeFileSync(file, readFileSync(file));
        saved.push(basename(file));
      }
    }
    const first = () => state.builds.find((build) => build.started > changes);
    const built = () => !!state.failure || !!first();
    if (!(await eventually(built))) {
      const trace = state.trace.slice(traced);
      const what = !trace.some((line) => / (chokidar|change) /.test(line)) ? 'no event' : !trace.some((line) => / START$/.test(line)) ? 'event, no START' : 'START, no END';
      const edited = [...new Set([...before.keys(), ...after.keys()])].filter((file) => before.get(file) !== after.get(file));
      const files = edited.map((file) => `${basename(file)}: ${existsSync(file) ? 'on disk' : 'gone'}${rollup ? `, ${watchedByRollup(file) ? 'in' : 'not in'} the watcher's set` : ''}`);
      expect.fail(`a build after: ${step.name}: ${what} (${files.join('; ')}${saved.length ? `; saved again: ${saved.join(', ')}` : ''})\n${trace.join('\n')}`);
    }
    if (state.failure) throw state.failure;
    const documents = documentsIn(first()!.code);
    expect(holds(step, documents), describeFailure(step, documents)).toBe(true);
  }
}

describe.each<BackendName>(['typescript', 'tsrs'])('what a compiled module depends on, on %s', (backend) => {
  const config = { schema: 'schema.graphql', backend };
  const input = (root: string) => Object.fromEntries(entries.map((name) => [name, join(root, 'src', files[name]!)]));

  it('Rollup watch mode', { timeout: compileLimit(10) }, async () => {
    const root = depsProject(`rollup-${backend}`);
    const state = newState();
    const watcher = rollupWatch({
      input: input(root),
      external,
      plugins: [nogqlRollup({ root, config }), typescript, capture(state)],
      output: { dir: join(root, 'dist'), format: 'esm' },
      // Polling (see watching.ts): on FSEvents, with other processes writing many files, each
      // step waited seconds for its edit to be reported (95 s in all).
      watch: rollupPolling,
    }) as unknown as Watcher;
    listen(watcher, state);
    try {
      await watches(root, state, true);
    } finally {
      await watcher.close();
    }
  });

  it('Rolldown watch mode', { timeout: compileLimit(9) }, async () => {
    const root = depsProject(`rolldown-${backend}`);
    const state = newState();
    const watcher = rolldownWatch({
      cwd: root,
      input: input(root),
      external,
      transform: { jsx: 'react-jsx' },
      plugins: [nogqlRolldown({ root, config }), capture(state)],
      output: { dir: join(root, 'dist'), format: 'esm' },
      // Polling: on FSEvents an edit went unseen for 20 s.
      watch: rolldownPolling,
    }) as unknown as Watcher;
    listen(watcher, state);
    try {
      await watches(root, state);
    } finally {
      await watcher.close();
    }
  });

  it('esbuild context().rebuild()', { timeout: compileLimit(2) }, async () => {
    const root = depsProject(`esbuild-${backend}`);
    const context = await esbuild.context({
      absWorkingDir: root,
      entryPoints: entries.map((name) => `src/${files[name]}`),
      bundle: true,
      format: 'esm',
      jsx: 'automatic',
      outdir: 'dist',
      write: false,
      packages: 'external',
      plugins: [nogqlEsbuild({ config })],
      logLevel: 'silent',
    });
    try {
      const rebuild = async () => (await context.rebuild()).outputFiles!.map((file) => file.text).join('\n');
      await rebuild();
      for (const step of steps) {
        step.apply(root);
        const documents = documentsIn(await rebuild());
        expect(holds(step, documents), describeFailure(step, documents)).toBe(true);
      }
    } finally {
      await context.dispose();
    }
  });

  it('esbuild context().watch() follows unbundled readers without an explicit rebuild', async () => {
    const root = depsProject(`esbuild-native-watch-${backend}`);
    const tsconfigFile = join(root, 'tsconfig.json');
    const tsconfig = JSON.parse(readFileSync(tsconfigFile, 'utf8'));
    tsconfig.include.push('app/screens');
    writeFileSync(tsconfigFile, JSON.stringify(tsconfig));
    const directory = join(root, 'src', 'screens');
    mkdirSync(directory);
    const reader = join(directory, 'reader.ts');
    const incidental = join(directory, 'incidental.ts');
    writeFileSync(incidental, 'export const placeholder = true;');
    const read = (field: string, source = '..') => `import type { Client } from '@urql/core';
import { connect } from '${source}/graphql';
import { viewer } from '${source}/queries';
export async function read(client: Client) { return (await connect(client).fetch(viewer))?.${field}; }
`;

    let viewer = '';
    let errors: esbuild.Message[] = [];
    async function expectFields(present: string, absent?: string) {
      const has = (field: string) => new RegExp(`\\b${field}\\b`).test(viewer);
      const matches = () => has(present) && (!absent || !has(absent));
      const finished = await eventually(() => errors.length > 0 || matches());
      expect(errors).toEqual([]);
      expect(finished, viewer).toBe(true);
    }
    const context = await esbuild.context({
      absWorkingDir: root, entryPoints: ['src/queries.ts'], bundle: true, format: 'esm',
      write: false, packages: 'external', logLevel: 'silent',
      plugins: [nogqlEsbuild({ config }), {
        name: 'capture',
        setup(build) {
          build.onEnd((result) => {
            errors = result.errors;
            viewer = documentsIn(result.outputFiles?.[0]?.text ?? '').viewer;
          });
        },
      }],
    });
    try {
      await context.watch();
      await expectFields('name', 'avatar');
      writeFileSync(reader, read('avatar'));
      await expectFields('avatar');
      writeFileSync(incidental, read('handle'));
      await expectFields('handle');
      rmSync(reader);
      await expectFields('handle', 'avatar');
      const futureRoot = join(root, 'app', 'screens');
      mkdirSync(futureRoot, { recursive: true });
      writeFileSync(join(futureRoot, 'reader.ts'), read('avatar', '../../src'));
      await expectFields('avatar');
    } finally {
      await context.dispose();
    }
  });
});

/**
 * Rollup's own gap, by its events: after every build Rollup adds the files and directories it
 * watches to chokidar again, also those it watches already, and chokidar reads a directory
 * added again as at the start (`ignoreInitial`): a module created at that moment goes into
 * its set and no event reports it. Here the module is created right as Rollup adds `src`
 * again after a build.
 */
describe('a module created as Rollup adds src again', () => {
  const config = { schema: 'schema.graphql', backend: 'typescript' as const };
  const reader = membershipSteps[0]!;

  async function created(name: string, test: (root: string, state: State, file: string) => Promise<void>): Promise<void> {
    const root = depsProject(name);
    const src = join(root, 'src');
    const file = join(src, 'avatar.ts');
    const state = newState();
    let armed = false;
    rollupFiles.adding = (paths) => {
      if (!armed || paths !== src) return;
      armed = false;
      reader.apply(root);
    };
    const watcher = rollupWatch({
      input: Object.fromEntries(entries.map((name) => [name, join(src, files[name]!)])),
      external,
      plugins: [nogqlRollup({ root, config }), typescript, capture(state)],
      output: { dir: join(root, 'dist'), format: 'esm' },
      watch: rollupPolling,
    }) as unknown as Watcher;
    listen(watcher, state);
    try {
      expect(await eventually(() => state.idle || !!state.failure, 60_000)).toBe(true);
      // A build, for an edit; as it ends Rollup adds src again, and the module appears then.
      armed = true;
      const builds = state.builds.length;
      touch([join(src, files.queries!)]);
      expect(await eventually(() => !armed && state.builds.length > builds)).toBe(true);
      // chokidar has read src (the module is in its set), and a poll round more: an event it
      // was going to give for the module, it has given.
      expect(await eventually(() => watchedByRollup(file))).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, POLL));
      await test(root, state, file);
    } finally {
      rollupFiles.adding = undefined;
      await watcher.close();
    }
  }

  it('is in the watcher\'s set, and no event reports it', { timeout: compileLimit(3) }, async () => {
    await created('rollup-readd-gap', async (_, state, file) => {
      expect(state.trace.filter((line) => line.endsWith(` ${file}`))).toEqual([]);
    });
  });

  // The build that edit starts finds the module (every build compares the project's files with
  // those the session knows), and compiles the definition's module again although Rollup holds
  // its text unchanged (`shouldTransformCachedModule`).
  it('the next edit of another module gives one build, which has its read', { timeout: compileLimit(3) }, async () => {
    await created('rollup-readd-next', async (root, state) => {
      const changes = state.changes;
      const builds = state.builds.length;
      touch([join(root, 'src', files.queries!)]);
      expect(await eventually(() => state.idle && state.builds.length > builds)).toBe(true);
      expect(state.builds.filter((build) => build.started > changes)).toHaveLength(1);
      const documents = documentsIn(state.builds.at(-1)!.code);
      expect(holds(reader, documents), describeFailure(reader, documents)).toBe(true);
    });
  });
});
