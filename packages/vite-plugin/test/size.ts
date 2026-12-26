/**
 * What an app pays for the runtime: small apps of size-fixture/, each built alone by Vite with the
 * plugin for production, the view library left out (`external`), gzip of the one chunk it makes.
 * The urql app is the baseline: the same screen written with urql alone.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build, type InlineConfig, type Rolldown } from 'vite';
import tactiql from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const runtime = join(here, '..', '..', 'runtime');

/** An app of the fixture: its project (react, preact, signals, urql) and its entry under `src/`. */
export interface SizeApp {
  readonly name: string;
  readonly project: 'react' | 'preact' | 'signals' | 'urql';
  readonly entry: string;
  /** Its row in the docs' table: the feature, what turns it on, and the app it is measured on top of. */
  readonly feature: string;
  readonly turnsOn: string;
  readonly over?: string;
}

export const APPS: readonly SizeApp[] = [
  {
    name: 'urql',
    project: 'urql',
    entry: 'urql.tsx',
    feature: 'urql alone',
    turnsOn: '`@urql/core` and `urql`, without TactiQL',
  },
  { name: 'query', project: 'react', entry: 'query.tsx', feature: 'Queries', turnsOn: '`startQuery()`', over: 'urql' },
  {
    name: 'connect',
    project: 'react',
    entry: 'connect.tsx',
    feature: 'Queries on connect()',
    turnsOn: '`connect({ url })` and its client in the `Provider`, as [Setup](setup.md) writes it',
    over: 'query',
  },
  {
    name: 'mutation',
    project: 'react',
    entry: 'mutation.tsx',
    feature: 'Mutations and events',
    turnsOn: '`startMutation()`, `startSubscription()`, `api.accept()`',
    over: 'query',
  },
  {
    name: 'optimistic',
    project: 'react',
    entry: 'optimistic.tsx',
    feature: 'Optimistic updates',
    turnsOn: '`optimistic` or `patch` in a call',
    over: 'mutation',
  },
  {
    name: 'lists',
    project: 'react',
    entry: 'lists.tsx',
    feature: 'Lists',
    turnsOn: '`insert` or `remove` in a call',
    over: 'mutation',
  },
  {
    name: 'later',
    project: 'react',
    entry: 'later.tsx',
    feature: 'Parts that come later',
    turnsOn: '`<Later>` (`@defer`)',
    over: 'query',
  },
  {
    name: 'names',
    project: 'react',
    entry: 'names.tsx',
    feature: 'Fields types return differently',
    turnsOn: 'a field that the types of a union or interface return with different types',
    over: 'query',
  },
  {
    name: 'feed',
    project: 'react',
    entry: 'feed.tsx',
    feature: 'Feeds',
    turnsOn: '`startPages()`, `definePages()`',
    over: 'query',
  },
  {
    name: 'normalized',
    project: 'react',
    entry: 'normalized.tsx',
    feature: 'Normalized cache',
    turnsOn: '`normalizedCache()` of `@tactiql/runtime/graphcache`, Graphcache included',
    over: 'query',
  },
  {
    name: 'hydrate',
    project: 'react',
    entry: 'hydrate.tsx',
    feature: 'Server rendering',
    turnsOn: '`<Hydrate>`',
    over: 'connect',
  },
  {
    name: 'preact',
    project: 'preact',
    entry: 'query.tsx',
    feature: 'Queries in Preact',
    turnsOn: "`runtime: '@tactiql/runtime/preact'`",
    over: 'urql',
  },
  {
    name: 'live',
    project: 'signals',
    entry: 'live.ts',
    feature: 'Live queries, no view library',
    turnsOn: '`api.live()` with `signals: true`',
    over: 'urql',
  },
];

/** What a build of one app weighs: the chunk's bytes gzipped, and each module's rendered bytes in it. */
export interface Measured {
  readonly gzip: number;
  readonly bytes: number;
  readonly modules: ReadonlyMap<string, number>;
  /** The chunk's code. */
  readonly code: string;
}

/**
 * Copies the fixture's projects under `scratch`, each with the runtime and the packages it
 * imports linked into its node_modules, as an app installs them.
 */
export function sizeProjects(scratch: string): string {
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
  cpSync(join(here, 'size-fixture'), scratch, { recursive: true });
  const modules = join(scratch, 'node_modules');
  const link = (name: string, target: string) => {
    const at = join(modules, name);
    if (existsSync(at)) return;
    mkdirSync(dirname(at), { recursive: true });
    symlinkSync(target, at, 'dir');
  };
  link('@tactiql/runtime', runtime);
  const installed = join(runtime, 'node_modules');
  for (const name of readdirSync(installed).filter((name) => !name.startsWith('.'))) {
    for (const inner of name.startsWith('@')
      ? readdirSync(join(installed, name)).map((inner) => `${name}/${inner}`)
      : [name]) {
      link(inner, join(installed, inner));
    }
  }
  return scratch;
}

const EXTERNAL = /^(react|react-dom|preact)(\/|$)/;

/** Builds one app for production and measures its chunk. */
export async function measure(
  scratch: string,
  app: SizeApp,
  mode: 'production' | 'development' = 'production',
): Promise<Measured> {
  const root = join(scratch, app.project);
  const outDir = join(scratch, 'dist', `${app.name}-${mode}`);
  const config: InlineConfig = {
    root,
    configFile: false,
    logLevel: 'silent',
    mode,
    // A development build checks reads as the dev server does (`verify`).
    plugins: app.project === 'urql' ? [] : [tactiql({ verify: mode === 'development' })],
    ...(app.project === 'preact' ? { oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } } } : {}),
    build: {
      outDir,
      emptyOutDir: true,
      minify: true,
      sourcemap: false,
      write: false,
      // An app's build, not a library's: Vite replaces `process.env.NODE_ENV` only in an app.
      rollupOptions: { input: join(root, 'src', app.entry), external: (id: string) => EXTERNAL.test(id) },
    },
  };
  // Vite's production mode is NODE_ENV's, which vitest sets to "test".
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = mode;
  let output: Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  try {
    output = (await build(config)) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  } finally {
    process.env.NODE_ENV = previous;
  }
  const chunks = (Array.isArray(output) ? output : [output])
    .flatMap((result) => result.output)
    .filter((file) => file.type === 'chunk');
  if (chunks.length !== 1)
    throw new Error(`${app.name}: expected one chunk, got ${chunks.map((chunk) => chunk.fileName).join(', ')}`);
  const [chunk] = chunks as Rolldown.OutputChunk[];
  const modules = new Map<string, number>();
  for (const [id, info] of Object.entries(chunk!.modules)) {
    if (info.renderedLength) modules.set(moduleName(id), (modules.get(moduleName(id)) ?? 0) + info.renderedLength);
  }
  return { gzip: gzipSync(chunk!.code, { level: 9 }).length, bytes: chunk!.code.length, modules, code: chunk!.code };
}

/** A module by its package and file: `@tactiql/runtime/optimistic.js`, `urql`, `app`. */
function moduleName(id: string): string {
  const path = id.replace(/\\/g, '/').replace(/\?.*$/, '');
  if (path.includes('/runtime/dist/'))
    return `runtime/${path.slice(path.lastIndexOf('/runtime/dist/') + '/runtime/dist/'.length)}`;
  const at = path.lastIndexOf('/node_modules/');
  if (at >= 0) {
    const rest = path.slice(at + '/node_modules/'.length).split('/');
    return rest[0]!.startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0]!;
  }
  return 'app';
}

/** Reads a measure back from a file of numbers (the budget). */
export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

/** The budget file: each app's most gzip bytes. */
export const BUDGET = join(here, 'size-budget.json');
/** The guide's section with the table of what each feature weighs. */
export const COSTS = join(here, '..', '..', '..', 'docs', 'guide', 'costs.md');
/** How far below its budget an app may come before the budget is lowered to it (so the table stays true). */
export const SLACK = 600;

/** A budget for a measure: a little over it, in whole hundreds of bytes. */
export function budgetFor(gzip: number): number {
  return Math.ceil((gzip + 100) / 100) * 100;
}

/** KB with one decimal, as the table writes them. */
export function kb(bytes: number): string {
  return (bytes / 1000).toFixed(1);
}

/** The table's rows from measures: each feature's KB on top of the app it names. */
export function tableRows(measured: ReadonlyMap<string, number>): string[] {
  const named = new Map(APPS.map((app) => [app.name, app]));
  return APPS.map((app) => {
    const own = measured.get(app.name)!;
    const over = app.over ? named.get(app.over)! : undefined;
    const size = over ? kb(own - measured.get(over.name)!) : kb(own);
    return `| ${app.feature} | ${app.turnsOn} | ${size} | ${over ? over.feature : '–'} |`;
  });
}

export const TABLE_HEAD = ['| Feature | What turns it on | KB gzip | On top of |', '| --- | --- | --- | --- |'];

/** The rows of the table in the guide, as written. */
export function documentedRows(costs: string): string[] {
  const lines = costs.split('\n');
  const start = lines.indexOf(TABLE_HEAD[0]!);
  if (start < 0) return [];
  const rows: string[] = [];
  for (let at = start + 2; at < lines.length && lines[at]!.startsWith('|'); at++) rows.push(lines[at]!);
  return rows;
}

/** The KB column of a row. */
export function rowKb(row: string): number {
  return Number(row.split('|')[3]!.trim());
}
