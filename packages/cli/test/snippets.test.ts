// Each section is a project on the todos schema. Only sections showing GraphQL need print.
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TOPIC_NAMES } from '@tactiql/compiler';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runCli, shareCompilers } from './in-process.ts';
import { compileLimit } from '../../../vitest.shared.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..');
const example = join(repo, 'examples', 'todos');
const scratch = join(example, '.tactiql');
mkdirSync(scratch, { recursive: true });
const dirs: string[] = [];

/** Commands run in this process (`runCli`), with one compiler per project: `print` after `check` answers from the compiler the check left. */
const compilers = shareCompilers();
afterEach(() => compilers.close());

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** What `tactiql ...args` prints in a directory. */
const tactiql = async (cwd: string, ...args: string[]): Promise<string> => (await runCli(cwd, args)).stdout;

function snippetSchema(): string {
  const schema = readFileSync(join(example, 'schema.graphql'), 'utf8');
  const extended = schema
    .replace(
      '  todoAdded: Todo!',
      '  todoAdded: Todo!\n  commentAdded(todo: ID!): Comment!\n  commentDeleted(todo: ID!): ID!',
    )
    .replace(
      '  deleteTodo(id: ID!): Boolean!\n',
      '  deleteTodo(id: ID!): Boolean!\n  renameTodo(id: ID!, text: String!): RenamePayload!\n  archiveTodo(id: ID!): Boolean!\n  react(todoId: ID!, emoji: String!): Todo!\n' +
        '  retitleTodo(id: ID!, text: String!): RetitleResult!\n  pin(id: ID!): Node\n',
    )
    .replace(
      '  comments(first: Int): [Comment!]!\n}',
      '  comments(first: Int): [Comment!]!\n  reactions: [Reaction!]!\n}',
    )
    .replace('  avatar(size: Int!): String!\n', '  avatar(size: Int!): String!\n  todoCount: Int!\n')
    // Drag-to-reorder: an order field the list sorts by, and the mutation that writes it.
    .replace(
      '  comments(first: Int): [Comment!]!\n  reactions',
      '  comments(first: Int): [Comment!]!\n  position: Float!\n  reactions',
    )
    .replace(
      '  deleteTodo(id: ID!): Boolean!\n',
      '  deleteTodo(id: ID!): Boolean!\n  moveTodo(id: ID!, position: Float!): Todo!\n',
    );
  if (
    !extended.includes('commentAdded') ||
    !extended.includes('renameTodo') ||
    !extended.includes('openCount') ||
    !extended.includes('todoCount') ||
    !extended.includes('reactions:') ||
    !extended.includes('position: Float!') ||
    !extended.includes('moveTodo')
  ) {
    throw new Error('The example schema changed: update snippetSchema()');
  }
  // A type without an id or a Query field that takes its key: a list of it reads later pages by its parent's path.
  const boards = extended.replace('  viewer: User!\n', '  viewer: User!\n  board(name: String!): Board\n');
  if (boards === extended) throw new Error('The example schema changed: update snippetSchema()');
  // A chat: its messages are read from their end.
  const chat = boards
    .replace(
      '  viewer: User!\n',
      '  viewer: User!\n  messages(channel: ID!, last: Int!, before: String): MessageConnection!\n',
    )
    .replace('type Mutation {\n', 'type Mutation {\n  sendMessage(channel: ID!, text: String!): Message!\n')
    .replace(
      '  hasNextPage: Boolean!\n  endCursor: String\n',
      '  hasNextPage: Boolean!\n  endCursor: String\n  hasPreviousPage: Boolean!\n  startCursor: String\n',
    );
  if (!chat.includes('messages(channel') || !chat.includes('sendMessage') || !chat.includes('startCursor'))
    throw new Error('The example schema changed: update snippetSchema()');
  // GitHub's labels: an issue's and a repository's, nullable connections of nullable lists;
  // its stargazers, edges with a field of their own (starredAt); labels added and taken off as events.
  const labels = chat
    .replace('  viewer: User!\n', '  viewer: User!\n  repository(owner: String!, name: String!): Repository\n')
    .replace(
      'type Mutation {\n',
      'type Mutation {\n  addLabelsToLabelable(input: LabelsInput!): LabelsPayload\n  removeLabelsFromLabelable(input: LabelsInput!): LabelsPayload\n  addStar(input: StarInput!): StarPayload\n',
    )
    .replace(
      'type Subscription {\n',
      'type Subscription {\n  labelAdded(labelable: ID!): Label!\n  labelRemoved(labelable: ID!): Label!\n',
    );
  if (
    !labels.includes('repository(owner') ||
    !labels.includes('addLabelsToLabelable') ||
    !labels.includes('labelAdded')
  )
    throw new Error('The example schema changed: update snippetSchema()');
  return (
    `${labels}\ntype RenamePayload {\n  todo: Todo\n  userErrors: [String!]!\n}\n` +
    'type Reaction {\n  emoji: String!\n  count: Int!\n  viewerHasReacted: Boolean!\n}\n' +
    'type ValidationError {\n  message: String!\n}\nunion RetitleResult = Todo | ValidationError\n' +
    'type Board {\n  name: String!\n  todoPages(first: Int!, after: String): TodoConnection!\n}\n' +
    'type Message {\n  id: ID!\n  text: String!\n}\ntype MessageEdge {\n  cursor: String!\n  node: Message!\n}\n' +
    'type MessageConnection {\n  edges: [MessageEdge!]!\n  pageInfo: PageInfo!\n}\n' +
    'type Label implements Node {\n  id: ID!\n  name: String!\n  color: String!\n}\ntype LabelEdge {\n  cursor: String!\n  node: Label\n}\n' +
    'type LabelConnection {\n  edges: [LabelEdge]\n  nodes: [Label]\n  pageInfo: PageInfo!\n  totalCount: Int!\n}\n' +
    'type Issue implements Node {\n  id: ID!\n  title: String!\n  labels(first: Int, after: String): LabelConnection\n}\n' +
    'type Repository implements Node {\n  id: ID!\n  issue(number: Int!): Issue\n  labels(first: Int, after: String): LabelConnection\n  stargazers(first: Int, after: String): StargazerConnection!\n}\n' +
    'type StargazerEdge {\n  cursor: String!\n  node: User!\n  starredAt: String!\n}\ntype StargazerConnection {\n  edges: [StargazerEdge]\n  pageInfo: PageInfo!\n  totalCount: Int!\n}\n' +
    'input StarInput {\n  starrableId: ID!\n}\ntype StarPayload {\n  starrable: Repository\n}\n' +
    'input LabelsInput {\n  labelableId: ID!\n  labelIds: [ID!]!\n}\ntype LabelsPayload {\n  labelable: Issue\n}\n'
  );
}

interface Snippets {
  files: Map<string, string>;
  documents: string[];
  /** Blocks marked `error TACTIQL…`: their files, and the code they must produce. */
  errors: { files: Map<string, string>; code: string }[];
  /** `text` blocks that quote `$ tactiql print <name>`: the name, and the lines quoted (`...` for lines left out). */
  prints: { name: string; lines: string[] }[];
  /** `text` blocks that quote `$ log <name>`: the section's exported function `<name>()`, and the lines (`log.sent`) it returns. */
  logs: { name: string; lines: string[] }[];
  /**
   * Blocks marked `example <dir>` (a directory under `examples/`): files of an app that runs, shown
   * whole. They compile with that app (and its own schema), not here; each is the file it names.
   */
  examples: { dir: string; file: string; text: string }[];
}

/** The first line of the guide's tutorial. */
const TUTORIAL = '# Build a small app\n';

/** The `## ` headings of a markdown document, after the introduction (`undefined`). */
function headings(markdown: string): (string | undefined)[] {
  return [undefined, ...[...markdown.matchAll(/^## .+$/gm)].map((match) => match[0])];
}

/** Adds the files a block names to `files`; every block must start with a file name. */
function readFiles(body: string, files: Map<string, string>, where: string): void {
  let file: string | undefined;
  for (const line of body.split('\n')) {
    const marker = /^\/\/ (\S+\.tsx?)$/.exec(line);
    if (marker) {
      file = marker[1]!;
      if (files.has(file)) throw new Error(`${where}: ${file} is shown twice`);
      files.set(file, '');
    } else if (file) {
      files.set(file, `${files.get(file)}${line}\n`);
    } else {
      throw new Error(
        `${where}: a ts/tsx block starts with the file it shows ("// src/TodoList.tsx"), or is marked as partial ` +
          '(```tsx fragment) or as an error (```tsx error TACTIQL1001) in its info string.',
      );
    }
  }
}

/** The code blocks of a markdown section. */
function snippets(markdown: string, heading: string | undefined): Snippets {
  // Without a heading: what comes before the first section.
  const start = heading === undefined ? 0 : markdown.indexOf(`\n${heading}\n`);
  if (start === -1) throw new Error(`No section "${heading}"`);
  const next = markdown.indexOf('\n## ', start + (heading?.length ?? 0) + 1);
  const section = markdown.slice(start, next === -1 ? undefined : next);
  const files = new Map<string, string>();
  // The tutorial is one app: a section adds to the files of those before it, and may show a file again.
  const carried = new Map<string, string>();
  if (markdown.startsWith(TUTORIAL)) {
    const before = headings(markdown);
    const previous = before[before.indexOf(heading) - 1];
    if (previous) for (const [file, text] of snippets(markdown, previous).files) carried.set(file, text);
  }
  const documents: string[] = [];
  const errors: Snippets['errors'] = [];
  const prints: Snippets['prints'] = [];
  const logs: Snippets['logs'] = [];
  const examples: Snippets['examples'] = [];
  for (const [, language, info, body] of section.matchAll(/```(\w+)([^\n]*)\n([\s\S]*?)```/g)) {
    const quoted = language === 'text' ? /^\$ tactiql print (\S+)\n/.exec(body!) : null;
    if (quoted) {
      prints.push({
        name: quoted[1]!,
        lines: body!
          .slice(quoted[0].length)
          .split('\n')
          .filter((line) => line.trim() && line.trim() !== '...'),
      });
      continue;
    }
    const logged = language === 'text' ? /^\$ log (\w+)\n/.exec(body!) : null;
    if (logged) {
      logs.push({
        name: logged[1]!,
        lines: body!
          .slice(logged[0].length)
          .split('\n')
          .filter((line) => line.trim()),
      });
      continue;
    }
    // The tutorial shows the schema of its own server.
    if (language === 'graphql' && info!.trim() === 'schema') continue;
    if (language === 'graphql') {
      documents.push(body!);
      continue;
    }
    if (language !== 'ts' && language !== 'tsx') continue;
    const [kind, code] = info!.trim().split(/\s+/);
    const where = `${heading ?? 'the introduction'}, block starting "${body!.split('\n')[0]}"`;
    if (kind === 'fragment') continue;
    if (kind === 'example') {
      if (!code) throw new Error(`${where}: name the example's directory: \`\`\`tsx example next/e2e/countries`);
      const own = new Map<string, string>();
      readFiles(body!, own, where);
      for (const [file, text] of own) examples.push({ dir: code, file, text });
      continue;
    }
    if (kind === 'error') {
      if (!/^TACTIQL\d{4}$/.test(code ?? '')) throw new Error(`${where}: name the code: \`\`\`tsx error TACTIQL1001`);
      const own = new Map<string, string>();
      readFiles(body!, own, where);
      errors.push({ files: own, code: code! });
      continue;
    }
    if (kind) throw new Error(`${where}: unknown info string "${info!.trim()}"`);
    readFiles(body!, files, where);
  }
  return { files: files.size ? new Map([...carried, ...files]) : carried, documents, errors, prints, logs, examples };
}

/** A document on one line without `__typename`, split into its definitions by name. */
function definitions(document: string): Map<string, string> {
  const flat = document
    .replace(/\b__typename\b/g, '')
    .replace(/\s+/g, ' ')
    .replace(/([{}(),:]) /g, '$1')
    .replace(/ ([{}(),:])/g, '$1')
    .trim();
  const out = new Map<string, string>();
  for (const definition of flat.split(/(?=\b(?:query|mutation|subscription|fragment) [A-Za-z_])/)) {
    const name = /^(?:query|mutation|subscription|fragment) ([A-Za-z_]\w*)/.exec(definition.trim())?.[1];
    if (name) out.set(name, definition.trim());
  }
  return out;
}

function run(dir: string, command: string, ...args: string[]) {
  const result = spawnSync(command, args, { cwd: dir, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

// Keep configuration examples under root/ so tsc sees them without replacing the project's config.
function writeProject({ files }: Pick<Snippets, 'files'>, options: { serverComponents?: boolean } = {}) {
  const dir = mkdtempSync(join(scratch, 'snippets-'));
  dirs.push(dir);
  // Samples of operation directives: a schema that declares one (Shopify's @inContext), and the config that names it.
  const directed = [...files.values()].some((text) => text.includes('operationDirectives'));
  const operationDirectives = directed ? { operationDirectives: { inContext: ['language'] } } : {};
  writeFileSync(
    join(dir, 'schema.graphql'),
    snippetSchema() +
      (directed
        ? '\nenum LanguageCode {\n  EN\n  FR\n}\ndirective @inContext(language: LanguageCode) on QUERY | MUTATION | SUBSCRIPTION\n'
        : ''),
  );
  // Samples of queries as signals: the option, and the signals they import (the runtime's).
  const signals = [...files.values()].some((text) => text.includes('.live('));
  const serverComponents = options.serverComponents ? { serverComponents: true } : {};
  // Samples of <Later>: the example's server answers @defer, its SDL does not declare it.
  const later = [...files.values()].some((text) => text.includes('<Later')) ? { later: 'defer' } : {};
  // Samples of Graphcache's options from the schema: the module next to the generated one.
  const graphcache = [...files.values()].some((text) => text.includes("from './graphql.cache'"))
    ? { graphcache: true }
    : {};
  writeFileSync(
    join(dir, 'tactiql.config.json'),
    JSON.stringify({
      schema: 'schema.graphql',
      output: 'src/graphql.ts',
      backend: 'typescript',
      ...(signals ? { signals } : {}),
      ...serverComponents,
      ...later,
      ...graphcache,
      ...operationDirectives,
    }),
  );
  // Next.js and the libraries are not installed next to the example: the types of what the samples import from them.
  mkdirSync(join(dir, 'root'), { recursive: true });
  writeFileSync(join(dir, 'root', 'next.d.ts'), NEXT_TYPES);
  // Nor are zustand and TanStack Table: the part of their types the samples use.
  writeFileSync(join(dir, 'root', 'zustand.d.ts'), ZUSTAND_TYPES);
  writeFileSync(join(dir, 'root', 'tanstack-table.d.ts'), TANSTACK_TABLE_TYPES);
  writeFileSync(join(dir, 'root', 'libraries.d.ts'), LIBRARY_TYPES);
  // Samples that wrap a screen in the QueryRoot "tactiql init" writes.
  const queryRoot =
    [...files.values()].some((text) => text.includes("from './QueryRoot'")) && !files.has('src/QueryRoot.tsx');
  if (signals) {
    mkdirSync(join(dir, 'node_modules', '@preact'), { recursive: true });
    symlinkSync(
      realpathSync(join(repo, 'packages', 'runtime', 'node_modules', '@preact', 'signals-core')),
      join(dir, 'node_modules', '@preact', 'signals-core'),
    );
  }
  // Samples that read process.env (a server's): Node's types, as the repository has them.
  const nodeTypes = [...files.values()].some((text) => text.includes('process.env'));
  if (nodeTypes) {
    mkdirSync(join(dir, 'node_modules', '@types'), { recursive: true });
    symlinkSync(
      realpathSync(join(repo, 'node_modules', '@types', 'node')),
      join(dir, 'node_modules', '@types', 'node'),
    );
  }
  // Samples of Graphcache: the package, as the runtime has it.
  if ([...files.values()].some((text) => text.includes("from '@urql/exchange-graphcache'"))) {
    mkdirSync(join(dir, 'node_modules', '@urql'), { recursive: true });
    symlinkSync(
      realpathSync(join(repo, 'packages', 'runtime', 'node_modules', '@urql', 'exchange-graphcache')),
      join(dir, 'node_modules', '@urql', 'exchange-graphcache'),
    );
  }
  // Samples of Preact's signals in a component (useSignal): the package, as the runtime has it.
  if ([...files.values()].some((text) => text.includes("from '@preact/signals'"))) {
    mkdirSync(join(dir, 'node_modules', '@preact'), { recursive: true });
    symlinkSync(
      realpathSync(join(repo, 'packages', 'runtime', 'node_modules', '@preact', 'signals')),
      join(dir, 'node_modules', '@preact', 'signals'),
    );
  }
  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'es2023',
        lib: ['es2023', 'dom'],
        module: 'esnext',
        moduleResolution: 'bundler',
        jsx: 'react-jsx',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: nodeTypes ? ['node'] : [],
      },
      include: ['src', 'app', 'root'],
    }),
  );
  const isSource = (file: string) => /^(src|app)\//.test(file);
  const sources = [...files.keys()].filter(isSource);
  for (const [file, text] of files) {
    const path = join(dir, isSource(file) ? file : join('root', file));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  if (queryRoot) writeFileSync(join(dir, 'src', 'QueryRoot.tsx'), QUERY_ROOT);
  return { dir, sources };
}

async function compile(shown: Pick<Snippets, 'files'>, options: { serverComponents?: boolean } = {}) {
  const { dir, sources } = writeProject(shown, options);
  // The check generates the schema module used by tsc.
  const check = JSON.parse(await tactiql(dir, 'check', '--json'));
  return { dir, check, sources };
}

async function printDocuments(dir: string, sources: string[]) {
  const print = JSON.parse(await tactiql(dir, 'print', ...sources, '--json'));
  const printed = new Map<string, string>();
  // A feed read again by its parent's path is listed with `sent: false` and has no document.
  for (const operation of print.operations)
    if (operation.document) for (const [name, text] of definitions(operation.document)) printed.set(name, text);
  // A fragment as its operations send it (what callbacks read merged in), or as written when none includes it.
  for (const fragment of print.fragments) {
    for (const [name, text] of definitions(fragment.sent[0]?.document ?? fragment.document)) printed.set(name, text);
  }
  return printed;
}

/** What the samples use of Next.js. */
const NEXT_TYPES = `declare module 'next/cache' {
  export function revalidatePath(path: string): void;
}
declare module 'next/server' {
  export function connection(): Promise<void>;
}
declare module 'next/headers' {
  export function cookies(): Promise<{ get(name: string): { value: string } | undefined }>;
  export function headers(): Promise<Headers>;
}
`;

/** The boundary the samples import from `./QueryRoot`, shorter than the one `tactiql init` writes. */
const QUERY_ROOT = `import type { ReactNode } from 'react';
import { QueryBoundary } from './graphql';
export function QueryRoot({ children }: { children: ReactNode }) {
  return <QueryBoundary pending="Loading" fallback={(error) => error.message}>{children}</QueryBoundary>;
}
`;

/** What the samples use of zustand 5, without its middleware types. */
const ZUSTAND_TYPES = `declare module 'zustand' {
  type SetState<T> = (partial: T | Partial<T> | ((state: T) => T | Partial<T>), replace?: false) => void;
  export interface StoreApi<T> {
    setState: SetState<T>;
    getState: () => T;
    subscribe: (listener: (state: T, previousState: T) => void) => () => void;
  }
  export type StateCreator<T> = (set: SetState<T>, get: () => T, api: StoreApi<T>) => T;
  type ExtractState<S> = S extends { getState: () => infer T } ? T : never;
  export type UseBoundStore<S extends StoreApi<unknown>> = { (): ExtractState<S>; <U>(selector: (state: ExtractState<S>) => U): U } & S;
  export function create<T>(): (initializer: StateCreator<T>) => UseBoundStore<StoreApi<T>>;
  export function create<T>(initializer: StateCreator<T>): UseBoundStore<StoreApi<T>>;
}
`;

/**
 * What the samples use of TanStack Table 8, trimmed from its published types: a column definition's
 * `accessorKey: (string & {}) | keyof TData`, and the column helper's `accessor`.
 */
const TANSTACK_TABLE_TYPES = `declare module '@tanstack/react-table' {
  interface IdentifiedColumnDef<TData> { id?: string; header?: string; cell?: unknown }
  type AccessorKeyColumnDef<TData> = IdentifiedColumnDef<TData> & { accessorKey: (string & {}) | keyof TData };
  type AccessorFnColumnDef<TData> = IdentifiedColumnDef<TData> & { accessorFn: (row: TData, index: number) => unknown };
  export type ColumnDef<TData> = AccessorKeyColumnDef<TData> | AccessorFnColumnDef<TData>;
  export interface ColumnHelper<T> {
    accessor<K extends keyof T>(key: K, column?: { header?: string }): ColumnDef<T>;
    accessor<V>(read: (row: T) => V, column: { id: string; header?: string }): ColumnDef<T>;
  }
  export function createColumnHelper<T>(): ColumnHelper<T>;
  export interface Cell<T> { id: string; column: { columnDef: ColumnDef<T> }; getContext(): unknown }
  export interface Row<T> { id: string; original: T; getVisibleCells(): Cell<T>[] }
  export interface Table<T> { getRowModel(): { rows: Row<T>[] } }
  export function getCoreRowModel<T>(): (table: Table<T>) => unknown;
  export function useReactTable<T>(options: { data: readonly T[]; columns: ColumnDef<T>[]; getCoreRowModel: (table: Table<T>) => unknown; getRowId?: (row: T) => string }): Table<T>;
  export function flexRender(render: unknown, context: unknown): string;
}
`;

/**
 * What the samples use of libraries that read fields by name, trimmed from their published types: lodash 4's
 * shorthands, a chart typed to take any rows, AG Grid 37's class component and column paths, react-data-grid 7's
 * columns typed with `NoInfer<R>`, and libraries that take their columns or series as children: PrimeReact 10's
 * `DataTable` and `Column` (a cell's `body` given the row typed any), recharts 3's `BarChart`, `Bar` and `XAxis` (each
 * child's keys typed by its own type parameter, a tick's formatter given the value).
 */
const LIBRARY_TYPES = `declare module 'lodash' {
  type Many<T> = T | readonly T[];
  type PropertyName = string | number | symbol;
  type PartialShallow<T> = { [P in keyof T]?: T[P] extends object ? object : T[P] };
  type IterateeShorthand<T> = PropertyName | [PropertyName, any] | PartialShallow<T>;
  type ListIterator<T, TResult> = (value: T, index: number, collection: List<T>) => TResult;
  type ListIteratee<T> = ListIterator<T, unknown> | IterateeShorthand<T>;
  interface List<T> {
    readonly length: number;
    readonly [n: number]: T;
  }
  type GetFieldType<T, P> = P extends \`\${infer Left}.\${infer Right}\`
    ? Left extends keyof T ? GetFieldType<NonNullable<T[Left]>, Right> : undefined
    : P extends keyof T ? T[P] : undefined;
  export function sortBy<T>(collection: List<T> | null | undefined, ...iteratees: Array<Many<ListIteratee<T>>>): T[];
  export function get<TObject, TPath extends string>(data: TObject, path: TPath): string extends TPath ? any : GetFieldType<TObject, TPath>;
}
declare module '@testing-library/react' {
  export function cleanup(): void;
  export function render(ui: unknown): void;
  export const fireEvent: { click(element: Element): boolean };
  export const screen: {
    getByText<T extends HTMLElement = HTMLElement>(text: string): T;
    findByText<T extends HTMLElement = HTMLElement>(text: string): Promise<T>;
  };
}
declare module 'charts' {
  export function BarChart(props: { data: any[]; dataKey: string }): null;
}
declare module 'ag-grid-community' {
  type Keys<T> = Extract<keyof T, string>;
  type OwnPaths<T> = { [K in Keys<T>]: \`\${K}\` }[Keys<T>];
  type NestedPaths<T, D extends unknown[]> = D['length'] extends 2 ? never : {
    [K in Keys<T>]: T[K] extends ((...args: any[]) => any) | undefined ? never
      : T[K] extends readonly unknown[] | null | undefined ? \`\${K}.\${number}\`
      : T[K] extends object | null | undefined ? \`\${K}.\${FieldPaths<NonNullable<T[K]>, [...D, unknown]>}\` : never;
  }[Keys<T>];
  type FieldPaths<T, D extends unknown[] = []> = OwnPaths<T> | NestedPaths<T, D>;
  export interface ICellRendererParams<TData = any> { data: TData | undefined; value: unknown }
  export interface ColDef<TData = any> {
    field?: FieldPaths<TData>;
    headerName?: string;
    valueGetter?: (params: { data: TData | undefined }) => unknown;
    cellRenderer?: any;
  }
}
declare module 'ag-grid-react' {
  import { Component } from 'react';
  import type { ColDef } from 'ag-grid-community';
  export interface AgGridReactProps<TData = any> { rowData?: TData[] | null; columnDefs?: ColDef<TData>[] | null }
  export class AgGridReact<TData = any> extends Component<AgGridReactProps<TData>> {}
}
declare module 'primereact/column' {
  import { Component, type ReactNode } from 'react';
  export interface ColumnBodyOptions { rowIndex: number; field: string }
  export interface ColumnProps {
    field?: string | undefined;
    header?: ReactNode | ((options: { props: ColumnProps }) => ReactNode);
    body?: ReactNode | ((data: any, options: ColumnBodyOptions) => ReactNode);
  }
  export class Column extends Component<ColumnProps, any> {}
}
declare module 'primereact/datatable' {
  import { Component, type ReactNode } from 'react';
  interface DataTableValue extends Record<string, any> {}
  interface DataTableValueArray extends Array<DataTableValue> {}
  export interface DataTableProps<TValue extends DataTableValueArray> { value?: TValue | undefined; children?: ReactNode }
  export class DataTable<TValue extends DataTableValueArray> extends Component<DataTableProps<TValue>, any> {}
}
declare module 'recharts' {
  import type { ReactElement } from 'react';
  type TypedDataKey<DataPointType = any, DataValueType = unknown> = unknown extends DataPointType ? string | number | ((obj: DataPointType) => DataValueType) : string extends keyof DataPointType ? string | number | ((obj: DataPointType) => DataValueType) : {
    [K in keyof DataPointType]: DataPointType[K] extends DataValueType ? K extends string | number ? K : never : never;
  }[keyof DataPointType] | (DataPointType extends ReadonlyArray<infer E> ? (E extends DataValueType ? \`\${number}\` : never) : never) | ((obj: DataPointType) => DataValueType);
  export type DataKey<DataPointType, DataValueType = any> = TypedDataKey<DataPointType, DataValueType>;
  export interface CartesianChartProps<DataPointType = unknown> { data?: ReadonlyArray<DataPointType>; children?: unknown }
  export const BarChart: <DataPointType = any>(props: CartesianChartProps<DataPointType>) => ReactElement;
  export interface BarProps<DataPointType, ValueAxisType> { data?: ReadonlyArray<DataPointType>; dataKey?: DataKey<DataPointType, ValueAxisType>; fill?: string }
  export const Bar: <DataPointType = any, ValueAxisType = any>(props: BarProps<DataPointType, ValueAxisType>) => ReactElement;
  export interface XAxisProps<DataPointType = any, DataValueType = any> {
    dataKey?: DataKey<DataPointType, DataValueType>;
    tickFormatter?: (value: any, index: number) => string;
  }
  export const XAxis: <DataPointType = any, DataValueType = any>(props: XAxisProps<DataPointType, DataValueType>) => ReactElement;
}
declare module 'react-data-grid' {
  export interface RenderCellProps<TRow> { row: TRow; rowIdx: number }
  export interface Column<TRow> { readonly key: string; readonly name: string; readonly renderCell?: ((props: RenderCellProps<TRow>) => unknown) | null }
  export function DataGrid<R>(props: { columns: readonly Column<NoInfer<R>>[]; rows: readonly R[] }): null;
}
`;

/** A section of a server-components page: a module marked for one side, or <Hydrate>. */
const forServer = (files: Map<string, string>) =>
  [...files.values()].some(
    (text) => /^'use (client|server)';$/m.test(text) || text.includes('<Hydrate') || text.includes("from 'next/"),
  );

/** A section's project, written before the tests with its schema module, and what the one tsc over every such project said of it. */
interface Prepared {
  dir: string;
  sources: string[];
  tsc: string[];
}

/**
 * Writes the project of each section that shows code and generates its schema module, then
 * type-checks them all with one `tsc -b`: each error belongs to the project whose file it
 * names, and an error that names none belongs to every project.
 */
async function prepare(
  sections: { key: string; markdown: string; heading: string | undefined; options: { serverComponents?: boolean } }[],
): Promise<Map<string, Prepared>> {
  const prepared = new Map<string, Prepared>();
  for (const { key, markdown, heading, options } of sections) {
    const shown = snippets(markdown, heading);
    if (!shown.files.size) continue;
    const { dir, sources } = writeProject(shown, options);
    const codegen = await runCli(dir, ['codegen']);
    expect(codegen.status, `${key}: ${codegen.stderr}`).toBe(0);
    prepared.set(key, { dir, sources, tsc: [] });
  }
  const projects = [...prepared.values()];
  const tsc = run(
    scratch,
    join(example, 'node_modules', '.bin', 'tsc'),
    '-b',
    ...projects.map((project) => join(project.dir, 'tsconfig.json')),
  );
  let owner: Prepared[] = projects;
  for (const line of `${tsc.stdout}${tsc.stderr}`.split('\n').filter((line) => line.trim())) {
    // An error starts with the file it is in; the lines after it explain it.
    if (!/^\s/.test(line))
      owner = projects.filter((project) => line.startsWith(`${relative(scratch, project.dir)}/`)).slice(0, 1);
    for (const project of owner.length ? owner : projects) project.tsc.push(line);
  }
  if (tsc.status !== 0 && projects.every((project) => !project.tsc.length))
    for (const project of projects) project.tsc.push(`tsc -b exited with ${tsc.status}`);
  return prepared;
}

/**
 * Compiles a section's samples and checks what it shows of them; the project's directory, when it has samples. A section
 * `prepare` wrote is checked in its project, with what tsc said of it.
 */
async function expectCompiles(
  markdown: string,
  heading: string | undefined,
  options: { serverComponents?: boolean } = {},
  prepared?: Prepared,
): Promise<string | undefined> {
  const shown = snippets(markdown, heading);
  let project: string | undefined;
  expect(shown.files.size + shown.errors.length).toBeGreaterThan(0);
  if (heading === '## Patterns') expect(shown.documents.length).toBeGreaterThanOrEqual(4);
  // Documents describe code that compiles.
  if (shown.documents.length) expect(shown.files.size).toBeGreaterThan(0);
  if (shown.files.size) {
    const { dir, check, sources } = prepared
      ? { ...prepared, check: JSON.parse(await tactiql(prepared.dir, 'check', '--json')) }
      : await compile(shown, options);
    project = dir;
    expect(check.diagnostics).toEqual([]);
    expect(check.ok).toBe(true);
    if (prepared) {
      expect(prepared.tsc.join('\n')).toBe('');
    } else {
      const tsc = run(dir, join(example, 'node_modules', '.bin', 'tsc'), '-p', '.');
      expect(tsc.stdout + tsc.stderr).toBe('');
      expect(tsc.status).toBe(0);
    }
    const printed = shown.documents.length ? await printDocuments(dir, sources) : new Map<string, string>();
    for (const document of shown.documents) {
      const named = definitions(document);
      expect(named.size, `a graphql block in ${heading ?? 'the introduction'} names its operations`).toBeGreaterThan(0);
      for (const [name, text] of named) {
        expect(printed.get(name), `${name} as tactiql print prints it`).toBe(text);
      }
    }
    // What the guide quotes of `tactiql print` is what it prints for the samples above it.
    for (const { name, lines } of shown.prints) {
      const output = (await tactiql(dir, 'print', name)).split('\n').map((line) => line.trimEnd());
      expect(
        lines.filter((line) => !output.includes(line.trimEnd())),
        `lines the guide quotes of tactiql print ${name} that it does not print`,
      ).toEqual([]);
    }
  } else {
    expect(shown.prints, 'a quoted tactiql print needs the samples it prints').toEqual([]);
  }
  for (const { files, code } of shown.errors) {
    const { check } = await compile({ files }, options);
    const codes = (check.diagnostics as { code: string }[]).map((diagnostic) => diagnostic.code);
    expect(new Set(codes), `the error sample for ${code} fails with that code only`).toEqual(new Set([code]));
  }
  return project;
}

/**
 * What the guide quotes of a request log is what its sample logs: each `$ log <name>` block's
 * lines are what the section's exported function `<name>()` returns (`log.sent`), run on the
 * modules as the compiler transforms them, against the fixture client the sample makes.
 */
async function expectLogs(markdown: string, heading: string | undefined, dir: string | undefined) {
  const { logs } = snippets(markdown, heading);
  if (!logs.length) return;
  expect(dir, 'a quoted log needs the samples that make it').toBeDefined();
  const out = join(dir!, 'out');
  // The compiler the section's check left.
  const compiler = compilers.get(dir!)!;
  expect(compiler).toBeDefined();
  const modules = new Map<string, string>();
  {
    for (const file of readdirSync(join(dir!, 'src'), { recursive: true }) as string[]) {
      if (!/\.tsx?$/.test(file)) continue;
      const path = join(dir!, 'src', file);
      const source = readFileSync(path, 'utf8');
      const code = /(^|\/)graphql(\.\w+)?\.ts$/.test(file) ? source : (compiler.transform(path)?.code ?? source);
      mkdirSync(dirname(join(out, file)), { recursive: true });
      writeFileSync(join(out, file), code);
      modules.set(join(out, file), source);
    }
  }
  for (const { name, lines } of logs) {
    const module = [...modules].find(([, source]) =>
      new RegExp(`export (async )?function ${name}\\b`).test(source),
    )?.[0];
    expect(module, `a sample exports ${name}()`).toBeDefined();
    const run = (await import(pathToFileURL(module!).href))[name] as () => Promise<string[]>;
    expect(await run(), `the lines the guide quotes of ${name}()`).toEqual(lines);
  }
}

/** Whether a section shows TypeScript. */
const showsCode = (markdown: string, heading: string | undefined): boolean => {
  const shown = snippets(markdown, heading);
  return shown.files.size + shown.errors.length > 0;
};

describe('documented patterns compile and print the documents shown', { timeout: compileLimit(5) }, () => {
  const guide = readFileSync(join(here, '..', 'agents.md'), 'utf8');
  const guideSections = headings(guide).filter((heading) => showsCode(guide, heading));
  it('compiles every section of the agent guide that shows code', () => {
    expect(guideSections).toContain('## Patterns');
  });
  it.each(guideSections.map((heading) => [heading ?? 'the introduction', heading]))(
    'tactiql agents: %s',
    async (_, heading) => {
      await expectCompiles(guide, heading, {}, projects.get(`agents.md: ${heading}`));
    },
  );

  // Each topic of `tactiql agents <topic>`; a section of a server-components page compiles with serverComponents.
  const topics = TOPIC_NAMES.flatMap((topic) => {
    const text = readFileSync(join(here, '..', 'topics', `${topic}.md`), 'utf8');
    return headings(text)
      .filter((heading) => showsCode(text, heading))
      .map((heading) => ({ topic, text, heading }));
  });
  it('compiles a section of every topic', () => {
    expect(new Set(topics.map(({ topic }) => topic))).toEqual(new Set(TOPIC_NAMES));
  });
  it.each(
    topics.map(({ topic, text, heading }) => [`${topic}: ${heading ?? 'the introduction'}`, text, heading, topic]),
  )('tactiql agents %s', async (_, text, heading, topic) => {
    await expectCompiles(
      text,
      heading,
      { serverComponents: forServer(snippets(text, heading).files) },
      projects.get(`topics/${topic}.md: ${heading}`),
    );
  });

  it('later-parts shows the todos example as it is, which its own test runs', () => {
    const text = readFileSync(join(here, '..', 'topics', 'later-parts.md'), 'utf8');
    const { files } = snippets(text, '## A header at once, a slow panel later');
    for (const file of ['src/details.ts', 'src/pageQueries.ts', 'src/TodoPage.tsx'])
      expect(files.get(file), file).toBe(readFileSync(join(example, file), 'utf8') + '\n');
    const test = readFileSync(join(example, 'test', 'TodoPage.test.tsx'), 'utf8');
    expect(files.get('src/TodoPage.test.tsx')).toBe(
      test.slice(test.indexOf('import ')).replaceAll("'../src/", "'./") + '\n',
    );
  });

  // The README and every file of the guide (docs/guide), each section on its own.
  const guideDir = join(repo, 'docs', 'guide');
  const manual = [
    { file: 'README.md', text: readFileSync(join(repo, 'README.md'), 'utf8') },
    ...readdirSync(guideDir)
      .filter((name) => name.endsWith('.md'))
      .sort()
      .map((name) => ({ file: `docs/guide/${name}`, text: readFileSync(join(guideDir, name), 'utf8') })),
  ];
  const doc = (file: string) => manual.find((entry) => entry.file === file)!.text;
  const sections = manual.flatMap(({ file, text }) =>
    headings(text)
      .filter((heading) => showsCode(text, heading))
      .map((heading) => ({ file, text, heading })),
  );
  it('compiles every section of the README and the guide that shows code', () => {
    const shown = (file: string) =>
      sections.filter((section) => section.file === file).map((section) => section.heading);
    expect(shown('README.md')).toEqual(expect.arrayContaining([undefined]));
    expect(shown('docs/guide/setup.md')).toEqual(expect.arrayContaining(['## Setup']));
    expect(shown('docs/guide/queries.md')).toEqual(expect.arrayContaining(['## Queries']));
    expect(shown('docs/guide/loading.md')).toEqual(expect.arrayContaining(['## Loading and errors', '## Refetching']));
    expect(shown('docs/guide/components.md')).toEqual(expect.arrayContaining(['## Fragment arguments']));
    expect(shown('docs/guide/patterns.md')).toEqual(expect.arrayContaining(['## Patterns']));
    expect(shown('docs/guide/mutations.md')).toEqual(expect.arrayContaining(['## Run a mutation']));
    expect(shown('docs/guide/lists.md')).toEqual(expect.arrayContaining(['## Remove and insert']));
    expect(shown('docs/guide/pagination.md')).toEqual(expect.arrayContaining(['## Pagination']));
    expect(shown('docs/guide/definitions.md')).toEqual(expect.arrayContaining(['## Queries outside components']));
    expect(shown('docs/guide/signals.md')).toEqual(expect.arrayContaining(['## Hold a result in signals']));
    expect(shown('docs/guide/testing.md')).toEqual(expect.arrayContaining(['## Testing']));
    expect(shown('docs/guide/debugging.md')).toEqual(expect.arrayContaining(['## Log every request']));
  });
  // A page about server components compiles with serverComponents, as a topic of them does.
  const SERVER_PAGES = new Set(['docs/guide/server.md', 'docs/guide/signed-in.md']);

  // Every section's project, written first and type-checked by one tsc.
  let projects = new Map<string, Prepared>();
  beforeAll(async () => {
    projects = await prepare([
      ...guideSections.map((heading) => ({ key: `agents.md: ${heading}`, markdown: guide, heading, options: {} })),
      ...topics.map(({ topic, text, heading }) => ({
        key: `topics/${topic}.md: ${heading}`,
        markdown: text,
        heading,
        options: { serverComponents: forServer(snippets(text, heading).files) },
      })),
      ...sections.map(({ file, text, heading }) => ({
        key: `${file}: ${heading}`,
        markdown: text,
        heading,
        options: { serverComponents: SERVER_PAGES.has(file) },
      })),
    ]);
  }, compileLimit(5));
  it.each(
    sections.map(({ file, text, heading }) => [`${file}: ${heading ?? 'the introduction'}`, text, heading, file]),
  )('%s', async (_, text, heading, file) => {
    await expectLogs(
      text,
      heading,
      await expectCompiles(
        text,
        heading,
        { serverComponents: SERVER_PAGES.has(file) },
        projects.get(`${file}: ${heading}`),
      ),
    );
  });

  it('the guide shows the same part that may come later as the topic (where a reader looks for @defer)', () => {
    const topic = snippets(
      readFileSync(join(here, '..', 'topics', 'later-parts.md'), 'utf8'),
      '## A header at once, a slow panel later',
    );
    const later = doc('docs/guide/later.md');
    // The topic also shows the test an agent writes for it.
    const app = (files: Map<string, string>) =>
      [...files].filter(([file]) => !file.includes('.test.')).map(([file, text]) => [file, text.trimEnd()]);
    expect(app(snippets(later, '## Without `@defer`: a query of its own').files)).toEqual(app(topic.files));
    expect(later).toContain(
      'Give the slow part its own component with its own query, and preload both queries together. For a\nlist that arrives page by page, use a [feed]',
    );
  });

  it("a block marked as an example's is that example's file, whole", () => {
    const shown = manual.flatMap(({ file, text }) =>
      headings(text).flatMap((heading) =>
        snippets(text, heading).examples.map((example) => ({ ...example, page: file })),
      ),
    );
    // The recipe of directive values from a cookie (the signed-in apps guide) is one.
    expect(
      shown.filter((example) => example.page === 'docs/guide/signed-in.md').map((example) => example.file),
    ).toEqual(expect.arrayContaining(['src/country.ts', 'src/app/shop/[id]/page.tsx', 'src/app/shop/[id]/Shop.tsx']));
    for (const { dir, file, text, page } of shown) {
      // A file of a block ends with a blank line when one is before the next file (or, the last one, the fence).
      expect(
        text.endsWith('\n\n') ? text.slice(0, -1) : text,
        `${page}: ${file} is not the file of examples/${dir}`,
      ).toBe(readFileSync(join(repo, 'examples', dir, file), 'utf8'));
    }
  });

  it('the guide shows the same patterns as the agents guide', () => {
    const patterns = snippets(guide, '## Patterns');
    const shown = snippets(doc('docs/guide/patterns.md'), '## Patterns');
    expect(shown.files).toEqual(patterns.files);
    expect(shown.documents).toEqual(patterns.documents);
  });

  it('a block without a file name, unless marked, fails', () => {
    const block = (info: string, body: string) => `\n## Patterns\n\n\`\`\`tsx${info}\n${body}\`\`\`\n`;
    const partial = '<TodoItem todo={todo} />\n';
    expect(() => snippets(block('', partial), '## Patterns')).toThrow('starts with the file it shows');
    expect(snippets(block(' fragment', partial), '## Patterns').files.size).toBe(0);
    expect(() => snippets(block(' error', partial), '## Patterns')).toThrow('name the code');
    expect(() => snippets(block(' partial', partial), '## Patterns')).toThrow('unknown info string');
  });

  it('an error sample must fail with the code it names', async () => {
    const markdown = (code: string) =>
      `\n## Errors\n\n\`\`\`ts error ${code}\n// src/Title.ts\nimport { startQuery } from './graphql';\nexport function Title() {\n  return startQuery().search;\n}\n\`\`\`\n`;
    await expectCompiles(markdown('TACTIQL1002'), '## Errors');
    await expect(expectCompiles(markdown('TACTIQL1001'), '## Errors')).rejects.toThrow(
      'the error sample for TACTIQL1001',
    );
  });

  it('a document that differs from what print prints fails', async () => {
    const markdown =
      "\n## Patterns\n\n```ts\n// src/Viewer.ts\nimport { startQuery } from './graphql';\nexport function Viewer() {\n  return startQuery().viewer.name;\n}\n```\n";
    const { dir, sources } = await compile(snippets(markdown, '## Patterns'));
    const printed = await printDocuments(dir, sources);
    expect([...printed.keys()]).toEqual(['ViewerQuery']);
    expect(printed.get('ViewerQuery')).toBe(
      definitions('query ViewerQuery {\n  viewer {\n    __typename\n    id\n    name\n  }\n}').get('ViewerQuery'),
    );
    expect(printed.get('ViewerQuery')).not.toBe(
      definitions('query ViewerQuery { viewer { name } }').get('ViewerQuery'),
    );
  });
});
