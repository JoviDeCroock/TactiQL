import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import * as esbuild from 'esbuild';
import { watch as rolldownWatch } from 'rolldown';
import type { Plugin as RollupPlugin } from 'rollup';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '@tactiql/compiler';
import tactiqlEsbuild from '../src/esbuild.ts';
import tactiqlRolldown from '../src/rolldown.ts';
import tactiqlRollup from '../src/rollup.ts';
import {
  depsProject,
  describeFailure,
  documentsIn,
  eventually,
  holds,
  membershipSteps,
  scratch,
  typeSteps,
} from '../../vite-plugin/test/deps.ts';
import {
  rolldownWatch as rolldownPolling,
  rollupWatch as rollupPolling,
  touch,
} from '../../vite-plugin/test/watching.ts';

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const require = createRequire(import.meta.url);
/**
 * Rollup through CommonJS: its watcher then uses the chokidar `dist/shared/index.js` exports
 * (the ES build bundles a copy of its own), whose watchers this file follows, so a step that
 * gets no build can say what the watcher saw.
 */
const { watch: rollupWatch } = require('rollup') as typeof import('rollup');
interface ChokidarWatcher {
  on(event: 'all', listener: (event: string, path: string) => void): ChokidarWatcher;
  getWatched(): Record<string, string[]>;
}
const { chokidar } = require(join(dirname(require.resolve('rollup')), 'shared', 'index.js')) as {
  chokidar: { watch(paths: unknown, options?: unknown): ChokidarWatcher };
};
const rollupFiles: { watchers: ChokidarWatcher[]; note?: (line: string) => void } = { watchers: [] };
const chokidarWatch = chokidar.watch;
chokidar.watch = (paths, options) => {
  const watcher = chokidarWatch(paths, options);
  rollupFiles.watchers.push(watcher);
  watcher.on('all', (event, path) => rollupFiles.note?.(`chokidar ${event} ${path}`));
  return watcher;
};
/** Whether one of Rollup's chokidar watchers has the file in its set. */
const watchedByRollup = (file: string) =>
  rollupFiles.watchers.some((watcher) => (watcher.getWatched()[dirname(file)] ?? []).includes(basename(file)));

const steps = [...typeSteps, ...membershipSteps];
const entries = ['queries', 'provider', 'list', 'contact', 'reader', 'badge'];
const files: Record<string, string> = {
  queries: 'queries.ts',
  provider: 'provider.tsx',
  list: 'list.ts',
  contact: 'contact.ts',
  reader: 'reader.tsx',
  badge: 'badge.ts',
};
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
    const result = esbuild.transformSync(code, {
      loader: id.endsWith('.tsx') ? 'tsx' : 'ts',
      jsx: 'automatic',
      format: 'esm',
      sourcemap: true,
    });
    return { code: result.code, map: result.map };
  },
};

/** Watcher events of Rollup and Rolldown. */
interface Watcher {
  on(
    event: 'event',
    listener: (event: { code: string; error?: unknown; result?: { close(): Promise<void> | void } }) => void,
  ): unknown;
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

const newState = (): State => ({
  code: '',
  failure: undefined,
  idle: false,
  changed: new Set(),
  changes: 0,
  started: 0,
  builds: [],
  trace: [],
});
const started = Date.now();
const note = (state: State, line: string) => state.trace.push(`${Date.now() - started} ms ${line}`);

function listen(watcher: Watcher, state: State): void {
  rollupFiles.note = (line) => note(state, line);
  watcher.on('event', (event) => {
    if (event.code !== 'BUNDLE_END') note(state, event.code);
    if (event.code === 'START') {
      state.idle = false;
      state.started = state.changes;
    }
    if (event.code === 'END') {
      state.idle = true;
      state.builds.push({ started: state.started, code: state.code });
    }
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
      state.code = Object.values(bundle)
        .map((chunk) => chunk.code ?? '')
        .join('\n');
    },
  };
}

/**
 * Applies each step, once the watcher watches the files, and waits for the first build
 * that read the files after a change it reported since: that build has the document the
 * step expects, not a later one. A step whose document stays the same (`same`) waits for
 * its build too, so the next step does not land in the middle of it.
 *
 * Rollup can miss a newly created module while chokidar rescans a directory.
 * Save the file again if the watcher picked it up without reporting it.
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
        expect(
          await eventually(() => reported(file) || watchedByRollup(file)),
          `${basename(file)} in Rollup's watcher`,
        ).toBe(true);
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
      const what = !trace.some((line) => / (chokidar|change) /.test(line))
        ? 'no event'
        : !trace.some((line) => / START$/.test(line))
          ? 'event, no START'
          : 'START, no END';
      const edited = [...new Set([...before.keys(), ...after.keys()])].filter(
        (file) => before.get(file) !== after.get(file),
      );
      const files = edited.map(
        (file) =>
          `${basename(file)}: ${existsSync(file) ? 'on disk' : 'gone'}${rollup ? `, ${watchedByRollup(file) ? 'in' : 'not in'} the watcher's set` : ''}`,
      );
      expect.fail(
        `a build after: ${step.name}: ${what} (${files.join('; ')}${saved.length ? `; saved again: ${saved.join(', ')}` : ''})\n${trace.join('\n')}`,
      );
    }
    if (state.failure) throw state.failure;
    const documents = documentsIn(first()!.code);
    expect(holds(step, documents), describeFailure(step, documents)).toBe(true);
  }
}

/**
 * The backend each tool's test runs on: one, alternating across the tools, so both meet the
 * steps (the Vite plugin's dependencies.test.ts runs the session itself on both). What a tool
 * does with a change does not depend on the backend: the session hands it to the checker the
 * same way whichever tool reported it, and the compiler's edit matrix
 * (`editMatrixCut.test.ts`) compares the session's compiles with cold builds on both backends.
 */
const backendOf = {
  rollup: 'tsrs',
  rolldown: 'typescript',
  rebuild: 'typescript',
  watch: 'tsrs',
} as const satisfies Record<string, BackendName>;

describe.each<BackendName>(['typescript', 'tsrs'])('what a compiled module depends on, on %s', (backend) => {
  const config = { schema: 'schema.graphql', backend };
  /** Whether the test runs on this backend (`backendOf`). */
  const on = (test: keyof typeof backendOf) => backendOf[test] === backend;
  const input = (root: string) => Object.fromEntries(entries.map((name) => [name, join(root, 'src', files[name]!)]));

  it.runIf(on('rollup'))('Rollup watch mode', { timeout: compileLimit(10) }, async () => {
    const root = depsProject(`rollup-${backend}`);
    const state = newState();
    const watcher = rollupWatch({
      input: input(root),
      external,
      plugins: [tactiqlRollup({ root, config }), typescript, capture(state)],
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

  it.runIf(on('rolldown'))('Rolldown watch mode', { timeout: compileLimit(9) }, async () => {
    const root = depsProject(`rolldown-${backend}`);
    const state = newState();
    const watcher = rolldownWatch({
      cwd: root,
      input: input(root),
      external,
      transform: { jsx: 'react-jsx' },
      plugins: [tactiqlRolldown({ root, config }), capture(state)],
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

  it.runIf(on('rebuild'))('esbuild context().rebuild()', { timeout: compileLimit(2) }, async () => {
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
      plugins: [tactiqlEsbuild({ config })],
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

  it.runIf(on('watch'))('esbuild context().watch() follows unbundled readers without an explicit rebuild', async () => {
    const root = depsProject(`esbuild-native-watch-${backend}`);
    const schema = join(root, 'schema.graphql');
    const original = readFileSync(schema);
    writeFileSync(schema, 'type Query {');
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
      absWorkingDir: root,
      entryPoints: ['src/queries.ts'],
      bundle: true,
      format: 'esm',
      write: false,
      packages: 'external',
      logLevel: 'silent',
      plugins: [
        tactiqlEsbuild({ config }),
        {
          name: 'capture',
          setup(build) {
            build.onEnd((result) => {
              errors = result.errors;
              viewer = documentsIn(result.outputFiles?.[0]?.text ?? '').viewer;
            });
          },
        },
      ],
    });
    try {
      await context.watch();
      expect(await eventually(() => errors.some((error) => error.text.includes('Syntax Error')))).toBe(true);
      // Only the schema changes. The first build never had a compiler or transformed a module.
      errors = [];
      writeFileSync(schema, original);
      await expectFields('name', 'avatar');
      // The first successful build now has a compiler. A failed reload must
      // keep the schema watched as well.
      writeFileSync(schema, 'type Query {');
      expect(await eventually(() => errors.some((error) => error.text.includes('Syntax Error')))).toBe(true);
      errors = [];
      writeFileSync(schema, original);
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

// Chokidar can miss the creation of a reader while it rescans src. Ignore that file
// explicitly so this tests recovery even when the real watcher would report it.
it('Rollup picks up an unreported reader on the next edit in one build', { timeout: compileLimit(3) }, async () => {
  const root = depsProject('rollup-unreported');
  const src = join(root, 'src');
  const file = join(src, 'avatar.ts');
  const edited = join(src, files.list!);
  const reader = membershipSteps[0]!;
  const state = newState();
  const watcher = rollupWatch({
    input: Object.fromEntries(entries.map((name) => [name, join(src, files[name]!)])),
    external,
    plugins: [
      tactiqlRollup({ root, config: { schema: 'schema.graphql', backend: 'typescript' } }),
      typescript,
      capture(state),
    ],
    output: { dir: join(root, 'dist'), format: 'esm' },
    watch: { chokidar: { ...rollupPolling.chokidar, ignored: file } },
  }) as unknown as Watcher;
  listen(watcher, state);
  try {
    expect(await eventually(() => !!state.failure || (state.idle && watchedByRollup(edited)))).toBe(true);
    if (state.failure) throw state.failure;
    expect(documentsIn(state.code).viewer).not.toContain('avatar');

    const builds = state.builds.length;
    reader.apply(root);
    touch([edited]);
    expect(await eventually(() => !!state.failure || (state.idle && state.builds.length > builds))).toBe(true);
    if (state.failure) throw state.failure;
    expect(state.changed.has(file)).toBe(false);
    expect(state.changed.has(edited)).toBe(true);
    expect(state.builds).toHaveLength(builds + 1);
    const documents = documentsIn(state.code);
    expect(holds(reader, documents), describeFailure(reader, documents)).toBe(true);
  } finally {
    await watcher.close();
  }
});
