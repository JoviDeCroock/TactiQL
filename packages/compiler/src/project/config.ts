/**
 * The configuration: what a user writes, the defaults, and how `tactiql.config.ts` is found and
 * loaded.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { readSourceText } from '../shared/source-text.ts';
import { basename, dirname, isAbsolute, join, matchesGlob, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { BackendName } from '../checker/backend.ts';
import { registry, type Fix, type TextEdit } from '../diagnostics/diagnostics.ts';
import { nearestCodes, nearestPhrase } from '../shared/nearest-names.ts';
import { displayed, notJson } from '../schema/schema.ts';
import { isNextProject, loadNextOptions, nextRoutes, type NextOptions, type NextRoutes } from './next.ts';

export interface PersistedConfig {
  /** Where to write the `{ id: document }` manifest. Defaults to `persisted-operations.json`. */
  manifest?: string;
  /**
   * Drop the document text from compiled modules so only ids ship to the client.
   * `'production'`: in production builds only (Vite's `isProduction`, webpack's `mode`, else
   * `NODE_ENV`); `true`: in every build, development ones included; never in the Vite
   * dev server. Leave this off when a normalized cache needs the documents at runtime.
   */
  stripDocuments?: boolean | 'production';
}

export interface TactiqlConfig {
  /** Project root. Defaults to the directory of the config file. */
  root?: string;
  /** GraphQL SDL file(s) describing the schema. */
  schema: string | string[];
  /** The generated TypeScript module selections are written against. Defaults to `src/graphql.ts`. */
  output?: string;
  /** Defaults to `tsconfig.json`. */
  tsconfig?: string;
  /** Type checker to run on. Defaults to `typescript`, falling back to `tsrs`. */
  backend?: BackendName;
  /** Module providing `startQuery` at runtime. Defaults to `@tactiql/runtime/react`. */
  runtime?: string;
  /** TypeScript types for custom scalars. */
  scalars?: Record<string, string>;
  /** Persisted operations: `true` for the defaults. */
  persisted?: boolean | PersistedConfig;
  /** Inline single-use fragments and combine matching selections in shorter query documents. Off by default. */
  optimizeQueries?: boolean;
  /**
   * How fragments with arguments are written. `inline` (the default) compiles them
   * away into plain GraphQL. `native` also prints the fragment arguments RFC syntax
   * and uses that document for the persisted manifest and operation id, for servers
   * that support it; the client still sends the inline document.
   */
  fragmentArguments?: 'inline' | 'native';
  /**
   * Fields every selection selects when its type has them (without arguments), so a
   * normalized cache can identify objects and mutation results update them. Defaults
   * to `['id']`; `false` selects only what the code reads.
   */
  keyFields?: string[] | false;
  /**
   * A type's key fields, where `keyFields` does not fit it: `{ Repository: ['nameWithOwner'] }`
   * (scalar fields of the type, without arguments), or `null` for a type whose objects have no
   * key and are stored inside the object that holds them (`{ Money: null }`). Selections, the
   * generated Graphcache `keys`, optimistic values and `startQuery(object)` all read it.
   */
  keys?: Record<string, string[] | null>;
  /**
   * With Graphcache: the object types without key fields that `keys` does not name are embedded
   * on purpose, each kept inside the object that holds it, so `tactiql check` stops noting them.
   * A type with a field of type `ID` is still noted: such a field is likely its key.
   */
  embedKeyless?: boolean;
  /**
   * What a mutation's result selects on each object with key fields. `own` (the default)
   * selects what the call and its optimistic value read, and the key fields, with what a list
   * shows that declares `stableUnder` for the fields the mutation changes: no other screen changes
   * the document or its persisted id, and a mounted query whose fields the result does not have
   * is asked again. `shared` also selects the fields without arguments that the
   * project's queries select on its type where that spares such a request; a read added to a
   * query can then change the documents (and persisted ids) of the mutations that return its type.
   */
  mutationResults?: 'shared' | 'own';
  /**
   * The same for a subscription's event. `shared` is the default here: no query is asked again
   * after an event, so a screen that shows a field the event does not have would keep the old
   * value. `own` selects only what the caller reads.
   */
  subscriptionResults?: 'shared' | 'own';
  /**
   * Queries as signals: `connect(client)` also returns `live(definition, arg)`, the
   * definition's result as `@preact/signals` signals. Takes `connect` from
   * `@tactiql/runtime/signals`, which needs `@preact/signals-core` (installed with
   * `@preact/signals` or `@preact/signals-react`). Off by default.
   */
  signals?: boolean;
  /**
   * React Server Components (the Next.js app router): modules are server components unless
   * a `'use client'` module imports them. A hook (`startQuery()` and the rest) in a server
   * module is an error (TACTIQL1185), a module-level `connect()` there a warning (TACTIQL1186),
   * and development builds check what client components read of props a server component
   * passed. Off by default; `@tactiql/next` does not turn it on for you.
   *
   * What the server runs starts at the files the framework runs: in a Next.js project, its
   * route files by their place (`app/.../page.tsx`, `route.ts`, `proxy.ts`, ...), with the
   * `distDir` and `pageExtensions` of `next.config.*`; elsewhere, the modules nothing in the
   * project imports. `entries` adds files the framework runs (globs, relative to the root).
   */
  serverComponents?: boolean | { entries?: string[] };
  /**
   * How later pages of a list that belongs to an object of a type read that object again,
   * for a type without `node(id:)`: a `Query` field returning the type whose arguments
   * are its key fields, `refetch: { Repository: 'repository' }`.
   */
  refetch?: Record<string, string>;
  /**
   * The app's client runs on Graphcache, a normalized cache, instead of urql's document cache
   * (the default). With `true`, `graphql.cache.ts` is written next to the generated module:
   * Graphcache's `possibleTypes` and `keys`, for `cacheExchange({ ...graphcache, updates })`;
   * and `tactiql print`, `check` and `mutationResults: 'shared'` go by Graphcache's rules.
   * `'schema'` also adds the whole schema (Graphcache then answers from what it has of a
   * query: partial results). Never taken from `package.json`: a module that imports
   * Graphcache without this setting is TACTIQL1251; `false` says that is meant.
   */
  graphcache?: boolean | 'schema';
  /**
   * Which modules are tests (globs, relative to the root). A test reads what the app fetches
   * and nothing more: a read of the app's data in a test adds no field to the app's operation
   * (a field the app does not fetch is TACTIQL1320), and an operation only tests start is left
   * out of the persisted manifest and of `graphql.cache.ts`. Default: `TEST_GLOBS`; `[]`: no
   * module is a test (every read adds to its operation, as before).
   */
  tests?: string[];
  /**
   * The operations snapshot (`tactiql.operations.graphql`): every request the app sends, field
   * by field, with where each field is read and how many times it is fetched, so a pull
   * request's diff shows what a change costs (`tactiql diff` says it in words). `tactiql codegen`
   * and the dev plugins keep it current; `tactiql check` fails when it is stale. A path: the
   * file (relative to the root). `false`: none. Not set: kept when the file exists
   * (`tactiql codegen --snapshot` writes it the first time).
   */
  snapshot?: boolean | string;
  /**
   * `'defer'`: the server answers `@defer` (one response in parts, for `<Later>`) although its SDL
   * does not declare the directive. With the directive in the SDL, nothing to set.
   */
  later?: 'defer';
  /**
   * Directives of the schema written on every operation of the kinds each is declared for
   * (`QUERY`, `MUTATION`, `SUBSCRIPTION`), with the arguments named here, each as a variable
   * of the operation (`$inContext_country`): `{ inContext: ['country', 'language'] }`. An
   * argument not named is never written; a required one must be named.
   */
  operationDirectives?: Record<string, string[]>;
  /**
   * Notes and warnings to leave out, or to report as errors, by code: `{ TACTIQL1342: 'off' }`,
   * `{ TACTIQL1372: 'error' }` (a read of a deprecated field fails `tactiql check` and the build).
   * An error stays an error either way (it means the code does not do what it reads as). For one
   * place, write `// tactiql-ignore TACTIQL1342` (in JSX, `{/* tactiql-ignore TACTIQL1342 *\/}`) on
   * the line before it; that leaves out a code made an error too.
   */
  diagnostics?: Record<string, 'off' | 'error'>;
}

/**
 * The modules that are tests when the config's `tests` does not say: test and spec files,
 * `__tests__` and `__mocks__` folders anywhere, the project's own `test`, `tests` and `e2e`
 * folders (at its root: `src/app/e2e/` is a route of the app), stories.
 */
/** The operations snapshot's file name when the config does not name one. */
export const SNAPSHOT_FILE = 'tactiql.operations.graphql';

export const TEST_GLOBS: readonly string[] = [
  '**/*.{test,spec}.*',
  '**/__tests__/**',
  '**/__mocks__/**',
  'test/**',
  'tests/**',
  'e2e/**',
  '**/*.stories.*',
];

export interface ResolvedConfig {
  root: string;
  schema: string[];
  output: string;
  tsconfig: string;
  backend: BackendName | undefined;
  runtime: string;
  scalars: Record<string, string>;
  persisted: Required<PersistedConfig> | undefined;
  optimizeQueries: boolean;
  fragmentArguments: 'inline' | 'native';
  keyFields: readonly string[];
  /** The config's `keys`: per type, its key fields, or `null` for none. */
  keys: Readonly<Record<string, readonly string[] | null>>;
  /** The config's `embedKeyless`: the keyless note names only the types without key fields that have an `ID` field. */
  embedKeyless: boolean;
  mutationResults: 'shared' | 'own';
  subscriptionResults: 'shared' | 'own';
  signals: boolean;
  serverComponents: boolean;
  /** Globs (relative to the root) of more files the framework runs on the server. */
  serverEntries: readonly string[];
  /** With `serverComponents` in a Next.js project: where its routes are. */
  next: NextRoutes | undefined;
  refetch: Readonly<Record<string, string>>;
  /**
   * The config file it was loaded from and the project's modules that file imports (a
   * shared constant, a list of scalars): a change of any is a change of the config. None
   * for a config given inline.
   */
  configFiles: readonly string[];
  /** Whether the app runs on Graphcache. Undefined: the config does not say, which is urql's document cache (see TACTIQL1251). */
  graphcache: boolean | 'schema' | undefined;
  /** Globs (relative to the root) of the modules that are tests (see `TactiqlConfig.tests`). */
  tests: readonly string[];
  /**
   * The operations snapshot's file, and whether the config asks for it (`true` or a path);
   * undefined with `snapshot: false`. Not asked for: kept only when the file exists.
   */
  snapshot: { file: string; explicit: boolean } | undefined;
  /** `'defer'`: `@defer` counts as declared (see `TactiqlConfig.later`). */
  later: 'defer' | undefined;
  /** The config's `operationDirectives`: per directive, the arguments written. Checked against the schema by `operationDirectivesOf`. */
  operationDirectives: Readonly<Record<string, readonly string[]>>;
  /** The notes and warnings left out, by code (see `TactiqlConfig.diagnostics`). */
  off: ReadonlySet<string>;
  /** The notes and warnings reported as errors, by code (see `TactiqlConfig.diagnostics`). */
  raised?: ReadonlySet<string> | undefined;
  /** The file loadConfig read the config from. */
  configFile?: string | undefined;
}

/**
 * The entries of `@tactiql/runtime` the generated schema module can import from (they
 * export `startQuery` and the rest), with what each is for.
 */
export const RUNTIME_ENTRIES: Readonly<Record<string, string>> = {
  '@tactiql/runtime/react': 'React; the default',
  '@tactiql/runtime/preact': 'Preact',
  '@tactiql/runtime': 'no view library: definitions and connect(), for Workers and scripts',
};

/**
 * The packages TactiQL publishes. A file one of them publishes is that package's code wherever a project reaches it
 * (see `ownPackageOf`): never a module of the project, and a call into it a call into a package. Only these names
 * count, not the scope: an app named `@tactiql/shop` is an app.
 */
export const TACTIQL_PACKAGES: ReadonlySet<string> = new Set([
  '@tactiql/runtime', '@tactiql/compiler', '@tactiql/cli', '@tactiql/next', '@tactiql/unplugin', '@tactiql/vite-plugin',
]);

/** What to tell someone whose `runtime` setting does not provide what the generated module imports. */
export function runtimeHelp(): string {
  const entries = Object.entries(RUNTIME_ENTRIES).map(([entry, use]) => `"${entry}" (${use})`).join(', ');
  return `Set "runtime" to ${entries}, or to a module of your own that exports the same functions and types.`;
}

export function defineConfig(config: TactiqlConfig): TactiqlConfig {
  return config;
}

/**
 * `next`: the options of the Next.js config, from `withTactiql()` or `next.config.*` (see
 * `loadConfig`); Next.js's defaults in a Next.js project without them.
 */
export function resolveConfig(config: TactiqlConfig, cwd: string = process.cwd(), next?: NextOptions): ResolvedConfig {
  const root = resolve(cwd, config.root ?? '.');
  const abs = (path: string) => (isAbsolute(path) ? path : resolve(root, path));
  if (config.optimizeQueries !== undefined && typeof config.optimizeQueries !== 'boolean') {
    throw new Error('tactiql: "optimizeQueries" must be true or false.');
  }
  const persisted = config.persisted === true ? {} : config.persisted || undefined;
  const schema = (Array.isArray(config.schema) ? config.schema : [config.schema]).map(abs);
  const output = abs(config.output ?? 'src/graphql.ts');
  // The output is overwritten on every run; make sure that can only hit a generated module.
  if (schema.includes(output) || !/\.[cm]?tsx?$/.test(output)) {
    throw new Error(`tactiql: "output" must be a TypeScript file of its own, but is ${output}. It is where the generated schema module is written.`);
  }
  const runtime = config.runtime ?? '@tactiql/runtime/react';
  // A misspelt entry of the runtime package: the generated module would import names that
  // do not exist, and only the type checker would say so.
  if (runtime.startsWith('@tactiql/runtime/') && !RUNTIME_ENTRIES[runtime]) {
    throw new Error(`tactiql: "runtime" is "${runtime}", which is not an entry of @tactiql/runtime. ${runtimeHelp()}`);
  }
  return {
    root,
    schema,
    output,
    tsconfig: abs(config.tsconfig ?? 'tsconfig.json'),
    backend: config.backend,
    runtime,
    scalars: config.scalars ?? {},
    persisted: persisted && {
      manifest: abs(persisted.manifest ?? 'persisted-operations.json'),
      stripDocuments: persisted.stripDocuments ?? false,
    },
    optimizeQueries: config.optimizeQueries ?? false,
    fragmentArguments: config.fragmentArguments ?? 'inline',
    keyFields: config.keyFields === false ? [] : (config.keyFields ?? ['id']),
    keys: keysOf(config.keys),
    embedKeyless: embedKeylessOf(config.embedKeyless),
    mutationResults: config.mutationResults ?? 'own',
    subscriptionResults: config.subscriptionResults ?? 'shared',
    signals: config.signals ?? false,
    serverComponents: !!config.serverComponents,
    serverEntries: typeof config.serverComponents === 'object' ? config.serverComponents.entries ?? [] : [],
    next: config.serverComponents && (next || isNextProject(root)) ? nextRoutes(root, next) : undefined,
    refetch: config.refetch ?? {},
    configFiles: [],
    graphcache: config.graphcache,
    tests: config.tests ?? TEST_GLOBS,
    snapshot: config.snapshot === false
      ? undefined
      : { file: abs(typeof config.snapshot === 'string' ? config.snapshot : SNAPSHOT_FILE), explicit: config.snapshot !== undefined },
    later: laterOf(config.later),
    operationDirectives: operationDirectivesConfig(config.operationDirectives),
    ...diagnosticCodes(config.diagnostics),
  };
}

/** The config's `operationDirectives`, each a directive's name with the names of the arguments it writes. */
function operationDirectivesConfig(directives: unknown): Readonly<Record<string, readonly string[]>> {
  if (directives === undefined) return {};
  const example = "operationDirectives: { inContext: ['country', 'language'] }";
  if (typeof directives !== 'object' || directives === null || Array.isArray(directives)) {
    throw new Error(`tactiql: "operationDirectives" is ${JSON.stringify(directives)}. It names directives of the schema with the arguments to send: ${example}.`);
  }
  for (const [name, args] of Object.entries(directives)) {
    if (name.startsWith('@')) {
      throw new Error(`tactiql: "operationDirectives" names "${name}". Name the directive without "@": operationDirectives: { ${name.slice(1)}: [...] }.`);
    }
    if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) {
      throw new Error(`tactiql: "operationDirectives" gives ${name} ${JSON.stringify(args)}. Give it the names of the arguments to send, [] for none: ${example}.`);
    }
  }
  return directives as Record<string, readonly string[]>;
}

/** The config's `embedKeyless`: a boolean. */
function embedKeylessOf(value: unknown): boolean {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') {
    throw new Error(`tactiql: "embedKeyless" is ${JSON.stringify(value)}. It is true when the types without key fields are embedded on purpose, else false (the default).`);
  }
  return value;
}

/** The config's `keys`, each a list of field names or `null`; what the schema says of them is checked with it (`keysProblems`). */
function keysOf(keys: unknown): Readonly<Record<string, readonly string[] | null>> {
  if (keys === undefined) return {};
  if (typeof keys !== 'object' || keys === null || Array.isArray(keys)) {
    throw new Error(`tactiql: "keys" is ${JSON.stringify(keys)}. It names types with their key fields, or null for none: keys: { Repository: ['nameWithOwner'], Money: null }.`);
  }
  for (const [type, fields] of Object.entries(keys)) {
    if (fields === null) continue;
    if (!Array.isArray(fields) || !fields.length || fields.some((field) => typeof field !== 'string')) {
      throw new Error(`tactiql: "keys" gives ${type} ${JSON.stringify(fields)}. Give a type its key fields, keys: { ${type}: ['id'] }, or null when it has none: keys: { ${type}: null }.`);
    }
  }
  return keys as Record<string, readonly string[] | null>;
}

function laterOf(later: unknown): 'defer' | undefined {
  if (later === undefined || later === 'defer') return later;
  throw new Error(`tactiql: "later" is ${JSON.stringify(later)}. The only setting is 'defer' (the server answers @defer although its SDL does not declare it): later: 'defer'.`);
}

/**
 * The codes `diagnostics` turns off, and those it makes errors; a value other than `'off'` or `'error'`, or a key that is
 * not a code, is a config error. Either on a code that is an error changes nothing: an error stays one.
 */
function diagnosticCodes(diagnostics: TactiqlConfig['diagnostics']): { off: ReadonlySet<string>; raised: ReadonlySet<string> } {
  const off = new Set<string>();
  const raised = new Set<string>();
  for (const [code, value] of Object.entries(diagnostics ?? {})) {
    // A code by the name it had before the rename (NOGQL1342): the name it has now.
    const renamed = /^NOGQL(\d{4})$/i.exec(code);
    if (renamed) {
      const now = `TACTIQL${renamed[1]}`;
      throw new Error(registry[now]
        ? `tactiql: "diagnostics" has "${code}": tactiql's codes are named TACTIQL now. Write "${now}": { ${now}: 'off' }.`
        : `tactiql: "diagnostics" has "${code}": tactiql's codes are named TACTIQL now, and ${now} is no code tactiql has${nearestPhrase(nearestCodes(now, Object.keys(registry)))}. Run "tactiql explain" for the list.`);
    }
    if (!/^TACTIQL\d{4}$/.test(code)) throw new Error(`tactiql: "diagnostics" has "${code}", which is not a code. Name one as tactiql prints it: { TACTIQL1342: 'off' }.`);
    if (!registry[code]) throw new Error(`tactiql: "diagnostics" has "${code}", which is no code tactiql has${nearestPhrase(nearestCodes(code, Object.keys(registry)))}. Run "tactiql explain" for the list.`);
    if (value !== 'off' && value !== 'error') {
      throw new Error(`tactiql: "diagnostics" sets ${code} to ${JSON.stringify(value)}. The settings are 'off' and 'error': { ${code}: 'off' } leaves it out, { ${code}: 'error' } reports it as an error.`);
    }
    (value === 'off' ? off : raised).add(code);
  }
  return { off, raised };
}

/**
 * Whether a module is a test, by the config's `tests` globs: the one definition the compiler,
 * the server graph and the manifest ask. A file outside the root is not.
 */
export function isTestModule(config: Pick<ResolvedConfig, 'root' | 'tests'>, file: string): boolean {
  if (!config.tests.length) return false;
  const path = relative(config.root, file).split(sep).join('/');
  if (!path || path.startsWith('../../') || isAbsolute(path)) return false;
  return config.tests.some((glob) => matchesGlob(path, glob));
}

const CONFIG_FILES = ['tactiql.config.ts', 'tactiql.config.mts', 'tactiql.config.mjs', 'tactiql.config.js', 'tactiql.config.json'];

// Node keeps the first result of importing a module, even when it threw. Remember
// which sources those cached modules came from. A changed import anywhere in
// the config needs the same fresh process as a watcher's reload.
const imported = new Map<string, string>();

/**
 * The config of the project in `cwd`. With `serverComponents` in a Next.js project, and no
 * `next` options handed over (as `withTactiql()` does), its `next.config.*` is loaded for them:
 * `tactiql check` sees the routes where the build does.
 */
export async function loadConfig(cwd: string = process.cwd(), file?: string, next?: NextOptions): Promise<ResolvedConfig> {
  const path = findConfigFile(cwd, file);
  if (!path || !existsSync(path)) {
    throw new Error(`tactiql: no config found in ${cwd}. Create a tactiql.config.ts that exports { schema: "schema.graphql" }.`);
  }
  const versions = new Map<string, string>();
  const configFiles = configModules(path, versions);
  let config: TactiqlConfig;
  try {
    if (path.endsWith('.json')) {
      config = jsonConfig(path, cwd);
    } else if (configFiles.some((file) => imported.has(file) && imported.get(file) !== versions.get(file))) {
      config = freshModule(path);
    } else {
      for (const [file, version] of versions) imported.set(file, version);
      try {
        const module = await import(pathToFileURL(path).href);
        config = module.default ?? module;
      } catch (error) {
        imported.set(path, '');
        throw error;
      }
    }
  } catch (error) {
    throw unloadable(path, error, cwd);
  }
  const root = resolve(dirname(path), config.root ?? '.');
  if (config.serverComponents && !next && isNextProject(root)) {
    try {
      next = await loadNextOptions(root);
    } catch (error) {
      // Next.js's defaults are right for most projects: say what was not read, and go on.
      console.warn(`tactiql: could not load the Next.js config of ${root} (${(error as Error).message}); routes are looked for with Next.js's defaults (distDir ".next", pageExtensions tsx, ts, jsx, js).`);
    }
  }
  return { ...resolveConfig(config, dirname(path), next), configFile: path, configFiles };
}

/**
 * Loads a config file again, as it is on disk now, the modules it imports included: in a
 * process of its own, since this one keeps the modules it imported. A config is data (no
 * function in it), which the process prints. Throws the error that loading it gives, for
 * a dev server to show while it keeps the last config that loaded (`previous`).
 */
export function reloadConfig(file: string, options: { next?: NextOptions; previous?: ResolvedConfig } = {}): ResolvedConfig {
  const config = file.endsWith('.json') ? jsonConfig(file, dirname(file)) : freshModule(file);
  const resolved = resolveConfig(config, dirname(file), options.next);
  // Without the Next.js options handed over (`withTactiql()`), the routes were found with
  // those of `next.config.*`, which this process does not load again: they stay.
  const next = !options.next && resolved.next && options.previous?.next ? options.previous.next : resolved.next;
  return { ...resolved, next, configFile: file, configFiles: configModules(file) };
}

function freshModule(file: string): TactiqlConfig {
  // The config and its imports may log to stdout. Only the last line is ours.
  const script = `const m = await import(${JSON.stringify(pathToFileURL(file).href)}); process.stdout.write('\\n' + JSON.stringify(m.default ?? m));`;
  try {
    const output = execFileSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', script], {
      cwd: dirname(file),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(output.slice(output.lastIndexOf('\n') + 1));
  } catch (error) {
    const output = String((error as { stderr?: unknown }).stderr ?? '').trim() || (error as Error).message;
    // Node prints the source line and a caret first: the error is the first line that names one.
    const lines = output.split('\n');
    const message = lines.find((line) => /^\w*Error\b|^\w+: /.test(line)) ?? lines[0];
    const at = moduleLine(lines[0], dirname(file));
    throw new Error(`tactiql: the config ${displayed(file, dirname(file))} could not be loaded${at ? ` (${at})` : ''}: ${message}`);
  }
}

/** A JSON config, or a `tactiql:` error naming the line where it is not JSON (the file named from `base`). */
function jsonConfig(file: string, base: string): TactiqlConfig {
  // JSON.parse refuses a byte order mark, which an editor may write.
  const text = readSourceText(file);
  try {
    return JSON.parse(text);
  } catch {
    const { at, why } = notJson(text);
    throw new Error(`tactiql: the config ${displayed(file, base)} could not be loaded (${displayed(file, base)}:${at}): it is not JSON, ${why}.`);
  }
}

/**
 * A config that did not load, as a `tactiql:` error naming it, and where a module does not parse:
 * Node says that on the first line of the stack for TypeScript, and to `node --check` for JavaScript.
 */
function unloadable(path: string, error: unknown, base: string): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (message.startsWith('tactiql:')) return error as Error;
  let at = error instanceof Error ? moduleLine(String(error.stack ?? '').split('\n')[0], base) : undefined;
  if (!at && error instanceof SyntaxError) {
    try {
      execFileSync(process.execPath, ['--check', path], { stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (check) {
      at = moduleLine(String((check as { stderr?: unknown }).stderr ?? '').split('\n')[0], base);
    }
  }
  return new Error(`tactiql: the config ${displayed(path, base)} could not be loaded${at ? ` (${at})` : ''}: ${message}`);
}

/** `tactiql.config.ts:3` from the `file:///…/tactiql.config.ts:3` line Node prints above a syntax error. */
function moduleLine(line: string | undefined, base: string): string | undefined {
  const match = /^(file:\/\/\S+|\/\S+):(\d+)$/.exec(line?.trim() ?? '');
  if (!match) return undefined;
  return `${displayed(match[1]!.startsWith('file:') ? fileURLToPath(match[1]!) : match[1]!, base)}:${match[2]}`;
}

/** A watcher can see a missing config or a missing relative import being created. */
export function configInputs(cwd: string, file?: string): string[] {
  const entry = findConfigFile(cwd, file);
  return entry ? configModules(entry, undefined, true) : CONFIG_FILES.map((name) => resolve(cwd, name));
}

/** A config file and the project modules it imports, followed through theirs (by their relative specifiers). */
function configModules(file: string, versions?: Map<string, string>, missing = false): string[] {
  const out: string[] = [];
  const queue = [file];
  while (queue.length) {
    const module = queue.shift()!;
    if (out.includes(module)) continue;
    out.push(module);
    let text: string;
    try {
      text = readFileSync(module, 'utf8');
    } catch {
      continue;
    }
    const specifiers = text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g);
    const before = queue.length;
    for (const [source, specifier] of specifiers) {
      const base = resolve(dirname(module), specifier!);
      if (source.startsWith('require')) {
        // Node resolves require('./settings') to settings.js even with a
        // settings.ts next to it. Follow the file it actually loaded.
        try {
          const path = createRequire(module).resolve(specifier!);
          if (existsSync(path)) {
            if (!path.endsWith('.node')) queue.push(path);
            continue;
          }
        } catch {
          // A failed startup must watch for the missing helper to appear.
        }
        if (missing) {
          if (!existsSync(base)) queue.push(base);
          queue.push(base + '.js', base + '.json', join(base, 'index.js'), join(base, 'index.json'), join(base, 'package.json'));
        }
        continue;
      }
      // TypeScript's: `./shared.js` names `./shared.ts`.
      const stem = base.replace(/\.[cm]?js$/, '');
      const found = [base, ...['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs', '.json'].map((extension) => stem + extension), join(base, 'index.ts'), join(base, 'index.js')]
        .find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
      if (found || missing) queue.push(found ?? base);
    }
    // Removing a file or changing which extension resolves can change the
    // import even when the importing module has exactly the same bytes.
    versions?.set(module, createHash('sha256').update(text).update('\0').update(JSON.stringify(queue.slice(before))).digest('hex'));
  }
  return out;
}

/** The config file of a project: the one it was loaded from, else the first of the names loadConfig looks for in its root. */
/** The config file of the project in `cwd` (`file`, resolved, else the first of tactiql.config.* there), before it is loaded. */
export function findConfigFile(cwd: string, file?: string): string | undefined {
  return file ? resolve(cwd, file) : CONFIG_FILES.map((name) => resolve(cwd, name)).find((candidate) => existsSync(candidate));
}

export function configFileOf(config: ResolvedConfig): string | undefined {
  return config.configFile ?? CONFIG_FILES.map((name) => resolve(config.root, name)).find((candidate) => existsSync(candidate));
}

/**
 * `signals: true` written into a config file (TACTIQL1147). In JSON, the edit is checked by
 * parsing the result: the same object, with signals true. In a module, only the object
 * literal `export default` or `export default defineConfig(...)` is given, with no spread
 * (one could set signals after it) and no other mention of signals than `signals: false`;
 * otherwise the fix has no edits and names the line to change.
 */
export function signalsFix(file: string, text: string): Fix {
  const name = basename(file);
  const lineOf = (offset: number) => text.slice(0, offset).split('\n').length;
  const by = (edits: TextEdit[], where?: number): Fix => edits.length
    ? { description: `Set signals: true in ${name}`, edits }
    : { description: `Set signals: true in the config ${where === undefined ? name : `${name}:${lineOf(where)}`} exports`, edits };
  // An insertion of `key: true,` before the first property, indented as it is.
  const insert = (open: number, key: string): TextEdit => {
    let at = open + 1;
    while (/\s/.test(text[at] ?? '')) at++;
    if (text[at] === '}') return { file, start: open + 1, end: at, text: ` ${key}: true ` };
    const space = text.slice(open + 1, at);
    const indent = space.includes('\n') ? '\n' + space.slice(space.lastIndexOf('\n') + 1) : ' ';
    return { file, start: at, end: at, text: `${key}: true,${indent}` };
  };
  if (file.endsWith('.json')) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text);
    } catch {
      return by([]);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return by([]);
    const falses = [...text.matchAll(/"signals"\s*:\s*(false)/g)];
    let edit: TextEdit | undefined;
    if (!('signals' in parsed)) edit = insert(text.indexOf('{'), '"signals"');
    else if (falses.length === 1) {
      const at = falses[0]!.index! + falses[0]![0].length - 'false'.length;
      edit = { file, start: at, end: at + 'false'.length, text: 'true' };
    }
    if (!edit) return by([], text.indexOf('{'));
    const fixed = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
    try {
      const sorted = (value: object) => JSON.stringify(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
      if (sorted(JSON.parse(fixed)) === sorted({ ...parsed, signals: true })) return by([edit]);
    } catch {
      // Not JSON after the edit: give the line instead.
    }
    return by([], text.indexOf('{'));
  }
  const exports = [...text.matchAll(/export\s+default\b/g)];
  if (exports.length !== 1) return by([]);
  const object = /export\s+default\s+(?:defineConfig\s*\(\s*)?\{/y;
  object.lastIndex = exports[0]!.index!;
  const match = object.exec(text);
  if (!match || text.includes('...')) return by([], exports[0]!.index);
  const mentions = [...text.matchAll(/\bsignals\b/g)];
  if (!mentions.length) return by([insert(match.index + match[0].length - 1, 'signals')]);
  const off = [...text.matchAll(/\bsignals\s*:\s*(false)\b/g)];
  if (mentions.length === 1 && off.length === 1) {
    const at = off[0]!.index! + off[0]![0].length - 'false'.length;
    return by([{ file, start: at, end: at + 'false'.length, text: 'true' }]);
  }
  return by([], exports[0]!.index);
}
