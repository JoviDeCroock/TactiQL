import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import {
  companionPath,
  generatedFiles,
  hasDefault,
  introspectSchema,
  keylessInSchema,
  loadConfig,
  resolveConfig,
  scalarsHint,
  SchemaModel,
  unconfiguredScalars,
  type Defaulted,
  type ResolvedConfig,
} from '@tactiql/compiler';
import { UsageError } from './errors.ts';
import { copiedModule, isFile, writeAgentFiles } from './agent-files.ts';
import { installer, runner, scriptRun, shellWord } from './runner.ts';
import type { Context } from './index.ts';

const CONFIG_FILES = ['tactiql.config.ts', 'tactiql.config.mts', 'tactiql.config.mjs', 'tactiql.config.js', 'tactiql.config.json'];
const VITE_CONFIGS = ['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs', 'vite.config.cts', 'vite.config.cjs'];
/** Where a schema file is looked for, in order: the project's directory, then these. */
const SCHEMA_DIRS = ['.', 'src', 'graphql', 'schema', 'src/graphql'];
const SOURCE_DIRS = ['src', 'app'];
const SOURCE_FILE = /\.[cm]?[jt]sx?$/;

export interface InitOptions {
  /** Write the section for coding agents (`agent-files.ts`): unless `--no-agents`. */
  agents: boolean;
  /** `--skills`: the skills for them too. */
  skills: boolean;
  dryRun: boolean;
  config: string | undefined;
  /** `--schema`: a file (SDL, or an introspection result in .json), or an endpoint (http, https) to introspect into schema.graphql. */
  schema: string | undefined;
  /** `--header "Name: value"`, sent to the endpoint when introspecting; written nowhere. */
  headers: readonly string[];
}

/** The first SDL file: `schema.graphql` first, in the project's directory, then in src/, graphql/, schema/. */
function findSchema(dir: string): string | undefined {
  for (const sub of SCHEMA_DIRS) {
    const at = join(dir, sub);
    if (!existsSync(at) || !statSync(at).isDirectory()) continue;
    if (existsSync(join(at, 'schema.graphql'))) return join(sub, 'schema.graphql').split(sep).join('/');
    const candidates = readdirSync(at).filter((name) => /\.(graphqls?|gql)$/.test(name)).sort();
    if (candidates[0]) return join(sub, candidates[0]).split(sep).join('/');
  }
  return undefined;
}

function manifest(dir: string): Record<'dependencies' | 'devDependencies' | 'scripts', Record<string, string> | undefined> {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  } catch {
    return { dependencies: undefined, devDependencies: undefined, scripts: undefined };
  }
}

/**
 * The next step of a Next.js app: one api per request, naming the visitor's session on both sides,
 * so that what `<Hydrate>` sends after a sign-in, a sign-out or another account is restored only into
 * that session's client (without it such a payload cannot say whose it is, and is asked again).
 */
const NEXT_SESSION_STEP =
  'Next.js: make one api per request, and with visitors who sign in name their session on both sides:\n\n' +
  '      export const getApi = cache(async () => connect({ url, fetchOptions, session: (await cookies()).get(\'session-id\')?.value }));\n\n' +
  '    and the browser\'s client of that session: connect({ url: \'/graphql\', session }), the same random id (never the token). ' +
  'Without it, what the server rendered before a sign-in, a sign-out or another account cannot say whose it is, and is asked again ' +
  '("tactiql agents server-components").';

/** How to make the client and its Provider, for an app that has neither. */
const clientHint = (component: string, preact: boolean) => ` The app has none yet; with the address of your API:

      import { cacheExchange, Client, fetchExchange } from '@urql/core';
      import { Provider } from '${preact ? '@urql/preact' : 'urql'}';

      const client = new Client({ url: '/graphql', exchanges: [cacheExchange, fetchExchange] });

      <Provider value={client}><QueryRoot><${component} /></QueryRoot></Provider>
`;

/** What takes back what this run did. */
function undoStep(created: readonly string[], edited: readonly string[]): string[] {
  const steps = [...(created.length ? ['delete the files written'] : []), ...(edited.length ? [`take back the edits in ${edited.join(', ')}`] : [])];
  return steps.length ? [`To go back: ${steps.join(', and ')}. Nothing else of the app was changed.`] : [];
}

/** The step for a Graphcache project whose schema has object types without a key (see `keylessInSchema`). */
function keylessStep(names: readonly string[], run: string): string {
  const shown = names.length > 6 ? `${names.slice(0, 5).join(', ')} and ${names.length - 5} more` : names.join(', ');
  return `Graphcache keeps an object without a key inside the one that holds it: ${shown} ${names.length > 1 ? 'have' : 'has'} no id. ` +
    `When "${run} check" notes one a screen selects, give it key fields in the config, keys: { ${names[0]}: ['<field>'] }, when they tell it ` +
    "apart from every other one anywhere in the data; where they are embedded on purpose, embedKeyless: true in the config ends the note " +
    "(the keys and embedKeyless rows of the table in the guide's configuration.md).";
}

/** Packages that bring `@preact/signals-core`, which `signals: true` builds on. */
const SIGNALS_PACKAGES = ['@preact/signals', '@preact/signals-react', '@preact/signals-core'];

/** A string literal of JavaScript. */
const quoted = (text: string) => `'${text.replace(/[\\']/g, '\\$&')}'`;

function configSource(schema: string, tsconfig: string | undefined, deps: Record<string, string>, graphcache: boolean): string {
  const runtime = deps.preact && !deps.react ? "  runtime: '@tactiql/runtime/preact',\n" : '';
  // A signals package in the project: queries as signals, `api.live()`.
  const signals = SIGNALS_PACKAGES.some((name) => deps[name]) ? '  signals: true,\n' : '';
  const project = tsconfig ? `  tsconfig: ${quoted(tsconfig)},\n` : '';
  // The app's own client runs on Graphcache: the normalized cache is opted in to here, never taken from package.json.
  const cache = graphcache ? '  graphcache: true,\n' : '';
  const body = `{\n  schema: ${quoted(schema)},\n  output: 'src/graphql.ts',\n${project}${runtime}${signals}${cache}}`;
  // `defineConfig` only adds types; without the compiler installed a plain object works.
  return deps['@tactiql/compiler']
    ? `import { defineConfig } from '@tactiql/compiler';\n\nexport default defineConfig(${body});\n`
    : `export default ${body};\n`;
}

/**
 * `QueryRoot`: Suspense and an error boundary in one, above the components that start
 * queries, with a retry button. Imports `QueryBoundary` from the generated module.
 */
function queryRootSource(generated: string, preact: boolean, next: boolean): string {
  const children = preact ? "import type { ComponentChildren } from 'preact';" : "import type { ReactNode } from 'react';";
  // A server component cannot hand the boundary its fallback function.
  return `${next ? "'use client';\n\n" : ''}${children}
import { QueryBoundary } from './${generated}';

/**
 * Put it around the app: what shows while queries load for the first time, and what shows
 * when one fails (or anything else below throws). Retry renders the children again, and the
 * queries that failed ask again. Nest more of them to keep a failure local.
 */
export function QueryRoot({ children }: { children: ${preact ? 'ComponentChildren' : 'ReactNode'} }) {
  return (
    <QueryBoundary
      pending={<p>Loading…</p>}
      fallback={(error, retry) => (
        <div role="alert">
          <p>{error.message}</p>
          <button type="button" onClick={retry}>
            Retry
          </button>
        </div>
      )}
    >
      {children}
    </QueryBoundary>
  );
}
`;
}

/**
 * `client.ts` for a project with Graphcache: the urql client with the generated options
 * spread into `normalizedCache()`, where the app's own `updates` go.
 */
function clientSource(cache: string): string {
  return `import { Client, fetchExchange } from '@urql/core';
import { normalizedCache } from '@tactiql/runtime/graphcache';
import { graphcache } from './${cache}';

/**
 * Pass it to urql's Provider. normalizedCache() is Graphcache's cacheExchange(), as tactiql uses it.
 * graphcache (generated): possibleTypes and keys; updates and the rest are yours.
 */
export const client = new Client({
  url: '/graphql',
  exchanges: [normalizedCache({ ...graphcache, updates: {} }), fetchExchange],
});
`;
}

/** JSON with comments and trailing commas (tsconfig files), or undefined. */
export function parseJsonc(text: string): unknown {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (char === '"') {
      const end = /"(?:[^"\\]|\\.)*"/y;
      end.lastIndex = i;
      const match = end.exec(text);
      if (!match) return undefined;
      out += match[0];
      i += match[0].length - 1;
    } else if (char === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (char === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      if (close < 0) return undefined;
      i = close + 1;
    } else out += char;
  }
  try {
    return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
  } catch {
    return undefined;
  }
}

interface Tsconfig {
  files?: string[];
  include?: string[];
  references?: { path: string }[];
  compilerOptions?: { baseUrl?: unknown };
}

function readTsconfig(path: string): Tsconfig | undefined {
  if (!existsSync(path)) return undefined;
  const parsed = parseJsonc(readFileSync(path, 'utf8'));
  return parsed && typeof parsed === 'object' ? (parsed as Tsconfig) : undefined;
}

function globToRegExp(glob: string): RegExp {
  let source = '';
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i]!;
    if (char === '*' && glob[i + 1] === '*') {
      // `**/` stands for whole directories: `**/api.ts` does not match `src/my-api.ts`.
      i++;
      if (glob[i + 1] === '/') {
        source += '(?:.*/)?';
        i++;
      } else source += '.*';
    } else if (char === '*') source += '[^/]*';
    else if (char === '?') source += '[^/]';
    else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`);
}

/** Whether a tsconfig's `files`/`include` take in `file` (its `exclude` and `extends` aside). */
function includes(tsconfigPath: string, config: Tsconfig, file: string): boolean {
  const dir = dirname(tsconfigPath);
  const rel = relative(dir, file).split(sep).join('/');
  if (rel.startsWith('..')) return false;
  if (config.files?.some((entry) => resolve(dir, entry) === file)) return true;
  const include = config.include ?? (config.files ? [] : ['**/*']);
  return include.some((entry) => {
    const pattern = entry.replace(/^\.(?:\/|$)/, '').replace(/\/$/, '');
    if (!pattern) return true;
    if (!/[*?]/.test(pattern)) return rel === pattern || rel.startsWith(`${pattern}/`);
    // As TypeScript reads it: a last name without a wildcard or a dot is a directory (`packages/*/src`).
    return globToRegExp(/[*?.][^/]*$/.test(pattern) ? pattern : `${pattern}/**/*`).test(rel);
  });
}

/**
 * The tsconfig the compiler reads: `tsconfig.json` when it takes in the generated module,
 * else the first of its references that does (a "solution" tsconfig, `files: []` with
 * references to tsconfig.app.json and tsconfig.node.json, as Vite's templates write it).
 */
function findTsconfig(root: string, output: string): { path: string | undefined; decision: string } {
  const main = join(root, 'tsconfig.json');
  const config = readTsconfig(main);
  if (!config) return { path: undefined, decision: 'tsconfig: no tsconfig.json found; add one that includes src/graphql.ts.' };
  if (includes(main, config, output)) return { path: undefined, decision: `tsconfig: tsconfig.json includes ${relative(root, output)}.` };
  for (const reference of config.references ?? []) {
    let path = resolve(root, reference.path);
    if (existsSync(path) && statSync(path).isDirectory()) path = join(path, 'tsconfig.json');
    const referenced = readTsconfig(path);
    if (referenced && includes(path, referenced, output)) {
      const rel = relative(root, path).split(sep).join('/');
      return { path: rel, decision: `tsconfig: ${rel} (tsconfig.json only references it; it includes ${relative(root, output)}).` };
    }
  }
  return { path: undefined, decision: `tsconfig: tsconfig.json does not include ${relative(root, output)}: add it to "include", or set "tsconfig" in the tactiql config.` };
}

function sourceFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 6 || !existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path, depth + 1);
      else if (SOURCE_FILE.test(entry.name) && isFile(path)) files.push(path);
    }
  };
  for (const dir of SOURCE_DIRS) walk(join(root, dir), 0);
  return files;
}

/** A module of the app that starts a query, to copy from: the one the section for agents names already, else the first. Not a test. */
function moduleWithQuery(root: string, config: ResolvedConfig): string | undefined {
  const generated = basename(config.output, extname(config.output)).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const imported = new RegExp(`^import\\s[^;]*\\bstartQuery(?:\\s+as\\s+(\\w+))?\\b[^;]*from\\s*['"](?:[^'"]*/)?${generated}(?:\\.[cm]?[jt]sx?)?['"]`, 'm');
  const starts = (file: string) => {
    const code = readFileSync(file, 'utf8').replace(/\/\*[^]*?\*\//g, '');
    const match = imported.exec(code);
    return !!match && code.includes(`${match[1] ?? 'startQuery'}(`, match.index + match[0].length);
  };
  const files = sourceFiles(root)
    .filter((file) => !/\.(test|spec|stories)\.[cm]?[jt]sx?$|[\\/](?:__tests__|tests?)[\\/]/.test(relative(root, file)))
    .sort();
  const named = copiedModule(root);
  return [...files.filter((file) => file === named), ...files].find(starts);
}

/** The command that type-checks the app: its own script, else `tsc` on the project the config names. A tsconfig.json that only references others checks nothing. */
function typecheckCommand(root: string, config: ResolvedConfig, run: string): string {
  const { scripts } = manifest(root);
  const script = ['typecheck', 'type-check', 'check-types', 'types', 'tsc'].find((name) => scripts?.[name]);
  if (script) return scriptRun(root, script);
  const project = relative(root, config.tsconfig).split(sep).join('/');
  return `${run.replace(/tactiql$/, 'tsc')}${project === 'tsconfig.json' ? '' : ` -p ${shellWord(project)}`} --noEmit`;
}

interface UrqlSetup {
  /** Modules that render urql's `Provider`. */
  provider: string[];
  /** Modules that make a urql client (`new Client(`, `createClient(`). */
  client: string[];
  /** Modules that set up Graphcache: its `cacheExchange`, or tactiql's `normalizedCache`. */
  graphcache: string[];
  /** Of those, the ones whose cache tactiql sees: `normalizedCache()`, or `afterCacheExchange()` after the app's own. */
  observed: string[];
  /** Of those, the ones that already import the generated Graphcache options. */
  spreads: string[];
}

/** Whether a module's code imports Graphcache: not a comment that names it, nor its types alone. */
export function importsGraphcache(text: string): boolean {
  if (!/@urql\/exchange-graphcache|@tactiql\/runtime\/graphcache/.test(text)) return false;
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
  return /(?:\b(?:import|export)\s+(?!type\s+[\w{*])[^;'"]*?\bfrom|\bimport|\b(?:import|require)\s*\()\s*['"](?:@urql\/exchange-graphcache(?:\/[^'"]*)?|@tactiql\/runtime\/graphcache)['"]/.test(code);
}

/** Where the app already has urql: its Provider, its client and Graphcache. */
function findUrql(root: string, generated: readonly string[]): UrqlSetup {
  const found: UrqlSetup = { provider: [], client: [], graphcache: [], observed: [], spreads: [] };
  for (const file of sourceFiles(root)) {
    if (generated.includes(file) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(file)) continue;
    const text = readFileSync(file, 'utf8');
    const urql = /from\s+['"](urql|@urql\/core|@urql\/preact|@tactiql\/runtime\/(react|preact))['"]/.test(text);
    const graphcache = importsGraphcache(text);
    if (!urql && !graphcache) continue;
    if (/<Provider\b[^>]*\bvalue=/.test(text) && /\bProvider\b[^;]*from\s+['"](urql|@urql\/preact|@tactiql\/runtime\/(react|preact))['"]/.test(text)) found.provider.push(file);
    // `new Client(...)`, or urql's own `createClient` (not an app function of that name).
    const own = /import\s*\{[^}]*\b(Client|createClient)\b[^}]*\}\s*from\s+['"](urql|@urql\/core|@urql\/preact)['"]/.exec(text);
    if (own && (own[1] === 'Client' ? /\bnew Client\s*\(/ : /\bcreateClient\s*\(/).test(text)) found.client.push(file);
    if (graphcache) {
      found.graphcache.push(file);
      if (/\b(?:normalizedCache|afterCacheExchange)\b/.test(text)) found.observed.push(file);
      if (/from\s+['"][^'"]*graphql\.cache(\.[cm]?[jt]s)?['"]/.test(text)) found.spreads.push(file);
    }
  }
  return found;
}

const ESLINT_CONFIGS = ['eslint.config.js', 'eslint.config.mjs', 'eslint.config.ts', 'eslint.config.mts', 'eslint.config.cjs', 'eslint.config.cts'];

/**
 * Adds the generated files to the one `globalIgnores([...])` of the ESLint config (what
 * create-vite's config has): ESLint reports the generated module's /* eslint-disable *\/ as
 * unused under its default settings, and the module is not the app's to lint.
 */
export function eslintEdit(root: string, paths: string[]): ViteEdit {
  const name = ESLINT_CONFIGS.find((candidate) => existsSync(join(root, candidate)));
  if (!name) return { kind: 'none' };
  const text = readFileSync(join(root, name), 'utf8');
  const missing = paths.filter((path) => !text.includes(path));
  if (!missing.length) return { kind: 'has', file: name };
  const ignores = [...text.matchAll(/\bglobalIgnores\(\s*\[([^\]]*)\]/g)];
  if (ignores.length !== 1) return { kind: 'manual', file: name, why: ignores.length ? `it has ${ignores.length} globalIgnores([...])` : 'it has no globalIgnores([...])' };
  const [match] = ignores;
  const items = match![1]!;
  const quote = /"/.test(items) && !/'/.test(items) ? '"' : "'";
  const added = missing.map((path) => `${quote}${path}${quote}`).join(', ');
  const body = items.trim() ? `${items.replace(/,?(\s*)$/, (_all, space: string) => `, ${added}${space}`)}` : added;
  const start = match!.index! + match![0].length - items.length - 1;
  return { kind: 'edit', file: name, text: `${text.slice(0, start)}${body}${text.slice(start + items.length)}` };
}

type ViteEdit =
  | { kind: 'none' }
  | { kind: 'has'; file: string }
  | { kind: 'edit'; file: string; text: string }
  | { kind: 'manual'; file: string; why: string };

/** Adds `tactiql()` first in the one `plugins: [` array of the Vite config, and its import. */
export function viteEdit(root: string): ViteEdit {
  const name = VITE_CONFIGS.find((candidate) => existsSync(join(root, candidate)));
  if (!name) return { kind: 'none' };
  const text = readFileSync(join(root, name), 'utf8');
  if (text.includes('@tactiql/vite-plugin')) return { kind: 'has', file: name };
  if (/\brequire\s*\(/.test(text) || name.endsWith('.cjs') || name.endsWith('.cts')) return { kind: 'manual', file: name, why: 'it is CommonJS' };
  const plugins = [...text.matchAll(/\bplugins\s*:\s*\[/g)];
  if (plugins.length !== 1) {
    return { kind: 'manual', file: name, why: plugins.length ? `it has ${plugins.length} plugins arrays` : 'it has no plugins: [...] array' };
  }
  if (/\btactiql\b/.test(text)) return { kind: 'manual', file: name, why: 'it already has something named tactiql' };
  const lines = text.split('\n');
  // After the last import declaration (one that spans lines ends at its `from '...'`).
  let last = -1;
  for (let i = 0; i < lines.length; i++) {
    if (!/^import\b/.test(lines[i]!)) continue;
    let end = i;
    while (end < lines.length && !/(from\s*['"][^'"]+['"]|^import\s*['"][^'"]+['"])\s*;?\s*$/.test(lines[end]!)) end++;
    if (end === lines.length) return { kind: 'manual', file: name, why: 'its imports could not be read' };
    last = end;
    i = end;
  }
  const quote = text.includes("'") || !text.includes('"') ? "'" : '"';
  const semi = /from\s*['"][^'"]+['"];/.test(text) || last < 0 ? ';' : '';
  lines.splice(last + 1, 0, `import tactiql from ${quote}@tactiql/vite-plugin${quote}${semi}`);
  const joined = lines.join('\n');
  const edited = joined.replace(/\bplugins\s*:\s*\[(\s*)(\]?)/, (_match, space: string, close: string) =>
    close ? 'plugins: [tactiql()]' : `plugins: [${space}tactiql(),${space.includes('\n') ? space : ' '}`);
  return { kind: 'edit', file: name, text: edited.replace(/tactiql\(\), \s+/, 'tactiql(), ') };
}

/** The names of the generated module's types an argument needs, and its TypeScript type. */
interface Arg {
  name: string;
  /** The component's prop for it: the argument's name, or the field's with it for a reserved one. */
  prop: string;
  type: string;
  imports: string[];
}

/** graphql-js types, read without importing graphql (the CLI does not depend on it). */
interface SchemaType {
  name?: string;
  ofType?: SchemaType;
  toString(): string;
  getFields?: () => Record<string, SchemaField>;
  getValues?: () => unknown[];
  getTypes?: () => SchemaType[];
}

interface SchemaField {
  name: string;
  type: SchemaType;
  args: readonly SchemaArg[];
}

/** An argument, with its default in either place graphql keeps one (see `hasDefault`). */
interface SchemaArg extends Defaulted {
  name: string;
  type: SchemaType;
}

/** An argument the call must pass: non-null, without a default. */
const needed = (arg: SchemaArg): boolean => arg.type.toString().endsWith('!') && !hasDefault(arg);

/** `[Book!]!` → { list: true, item nullable: false, nullable: false, name: 'Book' }. `nested`: a list of lists. */
function shape(type: SchemaType): { list: boolean; nested: boolean; itemNullable: boolean; nullable: boolean; name: string } {
  const text = type.toString();
  const nullable = !text.endsWith('!');
  const inner = text.replace(/!$/, '');
  const list = inner.startsWith('[');
  const item = list ? inner.slice(1, -1) : inner;
  return { list, nested: item.startsWith('['), itemNullable: !item.endsWith('!'), nullable, name: item.replace(/[[\]!]/g, '') };
}

const SCALAR_TYPES = new Map([['ID', 'string'], ['String', 'string'], ['Int', 'number'], ['Float', 'number'], ['Boolean', 'boolean']]);
/** Props a component never receives as passed: `key` and `ref` are React's, `children` is what it nests. */
const RESERVED_PROPS = ['key', 'ref', 'children'];
/** Names a module cannot bind, or that the component binds itself. */
const TAKEN = [
  ...['await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false'],
  ...['finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'new', 'null', 'return', 'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof'],
  ...['var', 'void', 'while', 'with', 'yield', 'let', 'static', 'implements', 'interface', 'package', 'private', 'protected', 'public', 'eval', 'arguments'],
  ...['undefined', 'String', 'QueryRoot', 'startQuery', 'query', 'index'],
];
/** The scalars that render as text. */
const TEXT = ['ID', 'String', 'Int', 'Float'];
const LABELS = ['name', 'title', 'text', 'label', 'displayName', 'login', 'username', 'email', 'code', 'slug'];

function pascal(name: string): string {
  return name.replace(/(^|_)([a-z])/g, (_match, _sep: string, char: string) => char.toUpperCase()).replace(/^[a-z]/, (char) => char.toUpperCase());
}

/** `name`, or the first of its names with a suffix that nothing in the component has yet. It has it from then on. */
function unused(name: string, suffix: string, taken: Set<string>): string {
  let free = name;
  while (taken.has(free)) free += suffix;
  taken.add(free);
  return free;
}

/** One of a list's items: `books` → `book`, `entities` → `entity`, `addresses` → `address`; `item` for a name not in -s. */
export function singular(name: string): string {
  if (/[^aeiou]ies$/.test(name)) return `${name.slice(0, -3)}y`;
  if (/(ss|x|z|ch|sh)es$/.test(name)) return name.slice(0, -2);
  return name.endsWith('s') && !name.endsWith('ss') && name.length > 1 ? name.slice(0, -1) : 'item';
}

/**
 * The first component to write: a query field an app reads, its required arguments as props, a list
 * rendered with its key and a field to show, of its first ten where the field takes a limit. A field
 * whose name starts with `_` is the server's own (federation's `_entities`, `_service`). One with a
 * required argument the component cannot take as a plain prop (an input object, a custom scalar) is
 * skipped, and one with a list of lists.
 */
export function firstComponent(model: SchemaModel, generated: string, client = false): { name: string; code: string } | undefined {
  const query = model.queryType ? (model.schema.getType(model.queryType) as SchemaType | undefined) : undefined;
  const plain = (type: SchemaField['type']) => {
    const named = model.schema.getType(shape(type).name) as SchemaType | undefined;
    return !shape(type).nested && (SCALAR_TYPES.has(shape(type).name) || !!named?.getValues);
  };
  // Without its limit a list may be all the server has, or an error. `first` is a connection's too.
  const limitOf = (candidate: SchemaField) =>
    candidate.args.find((arg) => (arg.name === 'first' || (arg.name === 'limit' && shape(candidate.type).list)) && /^Int!?$/.test(arg.type.toString()));
  const required = (candidate: SchemaField) => candidate.args.filter((arg) => needed(arg) && arg !== limitOf(candidate));
  const objects = (candidate: SchemaField) => {
    const type = model.schema.getType(shape(candidate.type).name) as SchemaType | undefined;
    return !!type?.getFields || !!type?.getTypes;
  };
  // The first field, in the schema's order, the user renders without inventing a value: no required argument,
  // and an object or a list of them. Only where there is none, one whose required arguments are plain props.
  const candidates = Object.values(query?.getFields?.() ?? {}).filter((candidate) => !candidate.name.startsWith('_') && !shape(candidate.type).nested && required(candidate).every((arg) => plain(arg.type)));
  const field =
    candidates.find((candidate) => objects(candidate) && !required(candidate).length) ??
    candidates.find(objects) ??
    candidates[0];
  if (!field) return undefined;
  const result = shape(field.type);
  const target = model.schema.getType(result.name) as SchemaType | undefined;
  const types = new Set(Object.keys(model.schema.getTypeMap()));
  const taken = new Set(TAKEN);
  // Not the name of a type, nor of the boundary next to it.
  const name = unused(pascal(field.name), 'View', new Set([...types, ...TAKEN]));
  taken.add(name);

  const args: Arg[] = required(field)
    .map((arg) => {
      const argShape = shape(arg.type);
      const base = SCALAR_TYPES.get(argShape.name) ?? argShape.name;
      const imports = SCALAR_TYPES.has(argShape.name) ? [] : [argShape.name];
      // React gives a component no `key`, `ref` (before 19) or `children` it was not passed as such:
      // such an argument is a prop named after the field (`codeOfConductKey`).
      const prop = unused(RESERVED_PROPS.includes(arg.name) || taken.has(arg.name) ? `${field.name}${pascal(arg.name)}` : arg.name, 'Value', taken);
      return { name: arg.name, prop, type: argShape.list ? `readonly ${argShape.itemNullable ? `(${base} | null)` : base}[]` : base, imports };
    });
  const limit = limitOf(field);
  const passed = [...args.map((arg) => (arg.prop === arg.name ? arg.name : `${arg.name}: ${arg.prop}`)), ...(limit ? [`${limit.name}: 10`] : [])];
  const call = field.args.length ? `query.${field.name}(${passed.length ? `{ ${passed.join(', ')} }` : ''})` : `query.${field.name}`;

  const fields = target?.getFields?.() ?? {};
  // A field to show: a scalar or an enum, not a list, without arguments.
  const scalar = (key: string) => {
    const candidate = fields[key];
    if (!candidate || candidate.args.length) return false;
    const of = shape(candidate.type);
    const type = model.schema.getType(of.name) as SchemaType | undefined;
    return !of.list && (TEXT.includes(of.name) || !!type?.getValues);
  };
  const label = LABELS.find(scalar) ?? Object.keys(fields).find((key) => key !== 'id' && scalar(key)) ?? (scalar('id') ? 'id' : undefined);
  const id = scalar('id') ? shape(fields.id!.type) : undefined;
  const variable = unused(result.list && !field.name.endsWith('s') ? `${field.name}List` : field.name, 'Value', taken);
  const item = result.list ? unused(singular(field.name), 'Item', taken) : variable;
  const object = !!target?.getFields || !!target?.getTypes;
  const show = (value: string, nullable: boolean) =>
    object ? (target?.getTypes && !label ? `${value}${nullable ? '?' : ''}.__typename` : `${value}${nullable ? '?' : ''}.${label ?? '__typename'}`) : `String(${value})`;

  let body: string;
  if (result.list) {
    const key = id ? (result.itemNullable || id.nullable ? `${item}${result.itemNullable ? '?' : ''}.id ?? index` : `${item}.id`) : 'index';
    const list = result.nullable ? `(${variable} ?? [])` : variable;
    const index = key.includes('index') ? ', index' : '';
    body =
      `  return (\n    <ul>\n      {${list}.map((${item}${index}) => (\n` +
      `        <li key={${key}}>{${show(item, result.itemNullable)}}</li>\n      ))}\n    </ul>\n  );`;
  } else {
    body = `${result.nullable ? `  if (${variable} == null) return <p>Not found</p>;\n` : ''}  return <p>{${show(variable, false)}}</p>;`;
  }
  const imports = [...new Set(args.flatMap((arg) => arg.imports))];
  const props = args.length ? `{ ${args.map((arg) => arg.prop).join(', ')} }: { ${args.map((arg) => `${arg.prop}: ${arg.type}`).join('; ')} }` : '';
  // In Next.js a component runs on the server unless it says otherwise, where startQuery() is an error.
  const code =
    `${client ? "'use client';\n\n" : ''}import { startQuery${imports.length ? `, type ${imports.join(', type ')}` : ''} } from './${generated}';\n\n` +
    `export function ${name}(${props}) {\n  const query = startQuery();\n  const ${variable} = ${call};\n${body}\n}\n`;
  return { name, code };
}

interface Result {
  dryRun: boolean;
  decisions: readonly string[];
  created: readonly string[];
  edited: readonly string[];
  next: readonly string[];
}

function printResult({ dryRun, decisions, created, edited, next }: Result): void {
  if (dryRun) console.log('Dry run: nothing is written.\n');
  for (const decision of decisions) console.log(`- ${decision}`);
  const verb = dryRun ? 'Would write' : 'Wrote';
  if (created.length || edited.length) console.log('');
  for (const file of created) console.log(`${verb} ${file}`);
  for (const file of edited) console.log(`${dryRun ? 'Would edit' : 'Edited'} ${file}`);
  if (!created.length && !edited.length) console.log('\nNothing to write.');
  console.log(`\nNext:\n${next.map((step) => `  - ${step}`).join('\n')}`);
}

export async function initProject(context: Context, options: InitOptions): Promise<number> {
  const { cwd } = context;
  const { dryRun } = options;
  const decisions: string[] = [];
  const created: string[] = [];
  const edited: string[] = [];
  const write = (path: string, text: string, list: string[] = created) => {
    list.push(relative(cwd, path).split(sep).join('/'));
    if (dryRun) return;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  const { dependencies, devDependencies } = manifest(cwd);
  const deps: Record<string, string> = { ...dependencies, ...devDependencies };
  const existing = options.config ?? CONFIG_FILES.find((name) => existsSync(join(cwd, name)));

  // The schema: --schema (a file, or an endpoint to introspect), else the config's, else a file found.
  let schemaFile: string | undefined;
  let introspected: string | undefined;
  if (options.schema && /^https?:\/\//.test(options.schema)) {
    const headers: Record<string, string> = {};
    for (const header of options.headers) {
      const colon = header.indexOf(':');
      if (colon <= 0) throw new UsageError(`--header takes "Name: value", got "${header}".`);
      headers[header.slice(0, colon).trim()] = header.slice(colon + 1).trim();
    }
    const sdl = await introspectSchema(options.schema, headers);
    introspected = sdl;
    schemaFile = 'schema.graphql';
    const path = join(cwd, schemaFile);
    const same = existsSync(path) && readFileSync(path, 'utf8') === sdl;
    const sent = options.headers.length ? ` with ${options.headers.length} header(s) from the command line, written nowhere` : '';
    decisions.push(`Schema: introspected ${options.schema}${sent}; ${same ? 'schema.graphql is up to date' : `${dryRun ? 'would write' : 'wrote'} its SDL to schema.graphql`}. Run "tactiql init --schema ${options.schema}" again when it changes.`);
    if (!same) write(path, sdl, existsSync(path) ? edited : created);
  } else if (options.schema) {
    if (!existsSync(resolve(cwd, options.schema))) throw new UsageError(`--schema ${options.schema}: no such file. Give an SDL file, an introspection result (.json), or an http(s) URL to introspect.`);
    schemaFile = relative(cwd, resolve(cwd, options.schema)).split(sep).join('/');
    decisions.push(`Schema: ${schemaFile} (--schema).`);
  } else if (!existing) {
    schemaFile = findSchema(cwd);
    if (!schemaFile) {
      throw new UsageError(
        `No GraphQL schema found in ${cwd} (looked for *.graphql, *.graphqls and *.gql here and in src/, graphql/, schema/). ` +
          'Save your schema\'s SDL as schema.graphql, or introspect your endpoint: tactiql init --schema https://your.api/graphql ' +
          '(an endpoint that needs a header: --header "Authorization: Bearer $TOKEN", read from your environment and written nowhere).',
      );
    }
    decisions.push(`Schema: ${schemaFile} (found in the project).`);
  }

  // The config: written once; an existing one is used as it is.
  let config: ResolvedConfig;
  if (existing) {
    decisions.push(`Config: ${existing} exists; using it as it is.`);
    if (schemaFile && options.schema) decisions.push(`Config: make sure its "schema" is '${schemaFile}'.`);
    config = await loadConfig(cwd, options.config);
    const tsconfig = readTsconfig(config.tsconfig);
    if (!existsSync(config.tsconfig)) decisions.push(`tsconfig: ${relative(cwd, config.tsconfig)} does not exist: point "tsconfig" in ${existing} at the one that includes ${relative(cwd, config.output)}.`);
    if (tsconfig && !includes(config.tsconfig, tsconfig, config.output)) {
      decisions.push(`tsconfig: ${relative(cwd, config.tsconfig)} does not include ${relative(cwd, config.output)}: add it to "include", or point "tsconfig" in ${existing} at one that does.`);
    }
  } else {
    const output = join(cwd, 'src/graphql.ts');
    const tsconfig = findTsconfig(cwd, output);
    decisions.push(tsconfig.decision);
    const normalized = findUrql(cwd, [companionPath(output, 'cache')]).graphcache.length > 0;
    const source = configSource(schemaFile!, tsconfig.path, deps, normalized);
    write(join(cwd, 'tactiql.config.ts'), source);
    decisions.push(`Config: ${dryRun ? 'would write' : 'wrote'} tactiql.config.ts (schema, output src/graphql.ts${tsconfig.path ? `, tsconfig ${tsconfig.path}` : ''}).`);
    config = dryRun
      ? resolveConfig({ schema: schemaFile!, output: 'src/graphql.ts', ...(tsconfig.path ? { tsconfig: tsconfig.path } : {}), ...(deps.preact && !deps.react ? { runtime: '@tactiql/runtime/preact' } : {}), ...(SIGNALS_PACKAGES.some((name) => deps[name]) ? { signals: true } : {}), ...(normalized ? { graphcache: true } : {}) }, cwd)
      : await loadConfig(cwd);
  }
  context.config = config;

  // TypeScript 7 dropped baseUrl, and the compiler does not follow an import through it (paths it does).
  const baseUrl = readTsconfig(config.tsconfig)?.compilerOptions?.baseUrl;
  if (typeof baseUrl === 'string') {
    const dir = baseUrl.replace(/^\.\/?/, '').replace(/\/$/, '');
    const mapped = `./${dir ? `${dir}/` : ''}*`;
    // A module there named like a package takes its place for every import of it: urql's types import 'graphql'.
    const shadows = resolve(dirname(config.tsconfig), baseUrl) === dirname(config.output) && /^graphql\.[cm]?tsx?$/.test(basename(config.output));
    decisions.push(
      `tsconfig: ${relative(cwd, config.tsconfig)} sets "baseUrl", which TypeScript 7 dropped: tactiql does not follow an import through it ` +
        `(from 'components/Row'), and what that module's components read is not fetched. Import it relatively, or write ` +
        `"paths": { "*": ["${mapped}"] } in its place (TypeScript 6's replacement), which tactiql follows.` +
        (shadows ? ` With "baseUrl", or that "paths" entry, ${relative(cwd, config.output)} takes the place of the graphql package for every import of 'graphql' (urql's types too): set "output" in the tactiql config to another name, such as ${relative(cwd, join(dirname(config.output), 'schema.ts'))}.` : ''),
    );
  }

  // The generated module and its companions, when they differ from what is there.
  // A dry run has not written the introspected SDL: read it from memory.
  const model = introspected && dryRun ? SchemaModel.fromSDL(introspected) : SchemaModel.fromFiles(config.schema, config.later, config.root);
  let generatedChanged = 0;
  for (const { path, code } of generatedFiles(config, model)) {
    if (existsSync(path) && readFileSync(path, 'utf8') === code) continue;
    generatedChanged++;
    write(path, code, existsSync(path) ? edited : created);
  }
  decisions.push(`Generated: ${generatedChanged ? `${dryRun ? 'would write' : 'wrote'} ${generatedFiles(config, model).map(({ path }) => relative(cwd, path)).join(', ')}` : `${relative(cwd, config.output)} is up to date`} (from the schema; "tactiql codegen" and the Vite plugin keep it so).`);
  const scalars = scalarsHint(unconfiguredScalars(model, config.scalars));

  // The operations snapshot. Not asked for in the config: "tactiql check" passes before the first
  // "tactiql codegen --snapshot" (it notes the command), and keeps it once the file is there.
  const snapshot = config.snapshot;
  const kept = snapshot && (snapshot.explicit || existsSync(snapshot.file));
  if (!snapshot) decisions.push('Snapshot: off ("snapshot: false" in the config).');
  else if (kept) decisions.push(`Snapshot: ${relative(cwd, snapshot.file)}, every request the app sends, field by field, with where each field is read ("tactiql codegen" and the Vite plugin keep it so).`);
  else decisions.push(`Snapshot: none yet; "tactiql codegen --snapshot" writes ${relative(cwd, snapshot.file)} (every request the app sends, field by field), and codegen and the Vite plugin keep it from then on.`);

  // A root QueryBoundary next to the generated module, unless there is one. Without a view
  // library (`runtime: '@tactiql/runtime'`) there are no components to put under it.
  const views = config.runtime !== '@tactiql/runtime';
  const preact = config.runtime === '@tactiql/runtime/preact';
  const generated = basename(config.output, extname(config.output));
  const root = join(dirname(config.output), 'QueryRoot.tsx');
  if (views && !existsSync(root)) {
    write(root, queryRootSource(generated, preact, !!deps.next));
    decisions.push(
      `QueryRoot: ${dryRun ? 'would write' : 'wrote'} ${relative(cwd, root)}: ${preact ? '<Suspense> (from preact/compat)' : 'Suspense'} and an error boundary ` +
        'in one, with a retry button; put it around the TactiQL screens.',
    );
  } else if (views) {
    decisions.push(`QueryRoot: ${relative(cwd, root)} exists; left as it is.`);
  }

  // urql: the app's own Provider and client, if it has them. TactiQL runs on them as they are.
  const urql = findUrql(cwd, generatedFiles(config, model).map(({ path }) => path));
  const show = (files: string[]) => files.map((file) => relative(cwd, file).split(sep).join('/')).join(', ');
  if (urql.provider.length) {
    decisions.push(
      `urql: the app renders urql's Provider in ${show(urql.provider)}${urql.client.length ? ` with the client of ${show(urql.client)}` : ''}. ` +
        'TactiQL screens run under it as it is: the same client, cache and exchanges (auth included); no second client is added.',
    );
  } else if (urql.client.length) {
    decisions.push(`urql: the app makes a client in ${show(urql.client)}; TactiQL screens run under the Provider that passes it. No second client is added.`);
  }
  // With Graphcache: a client module with the generated options spread in, unless the app has a client.
  const cache = companionPath(config.output, 'cache');
  const client = join(dirname(config.output), 'client.ts');
  const graphcache = !!config.graphcache && generatedFiles(config, model).some(({ path }) => path === cache);
  if (graphcache && !urql.client.length && !existsSync(client)) {
    write(client, clientSource(basename(cache).replace(/\.[cm]?ts$/, '')));
    decisions.push(`urql: no client found; ${dryRun ? 'would write' : 'wrote'} ${relative(cwd, client)} with Graphcache and the generated keys.`);
  } else if (graphcache && urql.spreads.length) {
    decisions.push(`Graphcache: ${show(urql.spreads)} already spreads the generated options (${relative(cwd, cache)}) into its cache.`);
  } else if (graphcache && urql.graphcache.length) {
    decisions.push(`Graphcache: spread the generated options into the app's cache in ${show(urql.graphcache)}: normalizedCache({ ...graphcache, ...yours }), graphcache from ${relative(cwd, cache)} (keys and possibleTypes for every type). Not edited: the app's options are its own.`);
  }
  if (config.graphcache === undefined && urql.graphcache.length) {
    decisions.push(`Graphcache: the app sets it up in ${show(urql.graphcache)}, and the config does not say so: add graphcache: true to it, and "tactiql codegen" writes ${relative(cwd, cache)} (keys and possibleTypes from the schema).`);
  }
  if (config.graphcache === undefined && !urql.graphcache.length && deps['@urql/exchange-graphcache']) {
    decisions.push("Cache: urql's document cache, the default. @urql/exchange-graphcache is installed and no module uses it: for a normalized cache, add graphcache: true to the config and run init again.");
  }
  // The app's own Graphcache client: tactiql sees what the cache forwards only in its own entry of it.
  const unobserved = urql.graphcache.filter((file) => !urql.observed.includes(file));
  if (graphcache && unobserved.length) {
    decisions.push(
      `Graphcache: in ${show(unobserved)}, write normalizedCache() from '@tactiql/runtime/graphcache' in place of Graphcache's cacheExchange(), ` +
        'with the same options: exchanges: [normalizedCache({ ...graphcache, ...yours }), fetchExchange]. Graphcache drops its own ask of a ' +
        "query when it misses while another query's answer passes; tactiql then sees that and asks the query once. Not edited.",
    );
  }

  // The Vite plugin.
  const vite = viteEdit(cwd);
  const pluginLine = preact ? 'plugins: [tactiql(), preact()]' : 'plugins: [tactiql(), react()]';
  if (vite.kind === 'has') decisions.push(`Vite: ${vite.file} already has @tactiql/vite-plugin.`);
  else if (vite.kind === 'edit') {
    write(join(cwd, vite.file), vite.text, edited);
    decisions.push(`Vite: ${dryRun ? 'would add' : 'added'} tactiql() first in the plugins of ${vite.file}, and its import.`);
  } else if (vite.kind === 'manual') {
    decisions.push(`Vite: ${vite.file} not edited (${vite.why}). Add these two lines yourself:\n      import tactiql from '@tactiql/vite-plugin';\n      ${pluginLine}  // tactiql() first`);
  } else {
    decisions.push(
      `Vite: no vite.config found. In a Vite app: import tactiql from '@tactiql/vite-plugin' and ${pluginLine}. ` +
        'Other bundlers: @tactiql/unplugin (esbuild, Rollup, Rolldown, webpack, Rspack); Next.js: @tactiql/next; no bundler: tactiql transform.',
    );
  }

  // ESLint reports the generated module's /* eslint-disable */ as unused under its default settings.
  const lintIgnored = [config.output, companionPath(config.output, 'testing')].map((path) => relative(cwd, path).split(sep).join('/'));
  const eslint = eslintEdit(cwd, lintIgnored);
  if (eslint.kind === 'has') decisions.push(`ESLint: ${eslint.file} already ignores ${lintIgnored.join(' and ')}.`);
  else if (eslint.kind === 'edit') {
    write(join(cwd, eslint.file), eslint.text, edited);
    decisions.push(`ESLint: ${dryRun ? 'would add' : 'added'} ${lintIgnored.join(' and ')} (generated) to the globalIgnores of ${eslint.file}.`);
  } else if (eslint.kind === 'manual') {
    decisions.push(`ESLint: ${eslint.file} not edited (${eslint.why}). Add ${lintIgnored.join(' and ')} to its ignores (generated).`);
  }

  // Graphcache keeps an object without a key inside the one that holds it: the types that may be one.
  const keyless = graphcache ? keylessInSchema(model, config) : [];
  const component = views ? firstComponent(model, generated, !!deps.next) : undefined;
  const componentPath = component && join(dirname(config.output), `${component.name}.tsx`);
  const componentFile = componentPath && relative(cwd, componentPath).split(sep).join('/');
  // The project's own tactiql, in a form that never downloads the unrelated npm package named tactiql.
  const run = runner(cwd);
  const named = options.config ? ` --config ${shellWord(options.config)}` : '';

  // The first component, once: with the config, unless the app has a module to copy from or a file of that name.
  let example = moduleWithQuery(cwd, config);
  const scaffolded = !existing && !example && !!component && !lstatSync(componentPath!, { throwIfNoEntry: false });
  if (scaffolded) {
    write(componentPath!, component.code);
    example = componentPath;
    decisions.push(`Example: ${dryRun ? 'would write' : 'wrote'} ${componentFile}, a component that reads a query field of your schema. Nothing renders it yet.`);
  }

  if (options.agents) {
    const typecheck = typecheckCommand(cwd, config, run);
    const app = { form: run, config: named, typecheck, schema: config.schema, generated: config.output, root: views ? root : undefined, example, next: !!deps.next };
    const agents = writeAgentFiles(cwd, app, options.skills, dryRun);
    created.push(...agents.created);
    edited.push(...agents.edited);
    decisions.push(...agents.decisions);
  }

  const next = [
    // The generated module imports its types from the runtime: until it is installed, "check" says TACTIQL1353 where a query starts.
    ...(deps['@tactiql/runtime'] ? [] : [`Install the runtime the generated module imports: "${installer(cwd, '@tactiql/runtime')}" (the version of tactiql).`]),
    ...(scalars ? [scalars] : []),
    // Nothing to write where a module starts a query already.
    ...(component
      ? scaffolded
        ? [`Render ${componentFile} under your urql Provider, inside <QueryRoot>.${urql.provider.length || urql.client.length || graphcache || deps.next ? '' : clientHint(component.name, preact)}`]
        : example ? [] : [`Write a component, ${componentFile}, and render it under your urql Provider, inside <QueryRoot>:\n\n${component.code.replace(/^/gm, '      ').replace(/^\s+$/gm, '')}`]
      : ['Read data: const query = startQuery(); query.<field> — imported from the generated module.']),
    ...(views && !component ? [`Render the app inside <QueryRoot> (${relative(cwd, root)}).`] : []),
    ...(snapshot ? [`${kept ? 'Commit' : `Once a screen reads data: "${run} codegen --snapshot", and commit`} ${relative(cwd, snapshot.file)} with each change: ` +
      `the pull request's diff shows what the change costs on the network, and "${run} diff" says it in words.`] : []),
    ...(deps.next ? [NEXT_SESSION_STEP] : []),
    ...(keyless.length ? [keylessStep(keyless, run)] : []),
    `Run "${run} check${named}" after every change, in this package (the one that depends on @tactiql/cli).`,
    ...undoStep(created, edited),
  ];
  if (context.json) {
    context.emit({ ok: true, diagnostics: [], dryRun, created, edited, config: existing ?? 'tactiql.config.ts', decisions, component: component && { file: componentFile, code: component.code }, next });
  } else printResult({ dryRun, decisions, created, edited, next });
  return 0;
}

