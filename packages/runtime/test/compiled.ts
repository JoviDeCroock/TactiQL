/**
 * Programs compiled by the nogql compiler and run on this runtime, against an in-process
 * GraphQL executor: what the compiler writes into a definition's variables and what the
 * runtime does with them, end to end. Each project is written to a scratch directory, every
 * module goes through `compiler.transform()` (with the development check, or without it as a
 * production build), and the output is imported here, with `@nogql/runtime` resolved to
 * this package's sources.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildSchema, graphql } from 'graphql';
import { Compiler, resolveConfig, type BackendName, type Diagnostic } from '../../compiler/src/index.ts';
import { setRuntimeGuard } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const sources = join(here, '..', 'src');
const scratch = join(here, '.scratch', `compiled-${process.pid}`);

export const SDL = `
type Query {
  todo(id: ID!): Todo
  todos(limit: Int): [Todo!]!
}
type Todo {
  id: ID!
  text: String!
  done: Boolean!
  tags: [String!]!
  author: User
  comments(first: Int): [Comment!]!
  note(locale: String): String
}
type User {
  id: ID!
  name: String!
  avatar(size: Int!): String
}
type Comment {
  id: ID!
  body: String!
}
`;
const schema = buildSchema(SDL);

/** What the server knows: todo `n` has text `todo n`, an author `user n`, `first` comments, a note in the locale asked. */
export function rootValue() {
  const user = (n: string) => ({ id: `u${n}`, name: `user ${n}`, avatar: ({ size }: { size: number }) => `avatar-${size}` });
  const todo = (id: string) => ({
    id,
    text: `todo ${id}`,
    done: id === '2',
    tags: ['a', 'b'],
    author: user(id),
    comments: ({ first }: { first?: number | null }) => Array.from({ length: first ?? 2 }, (_, index) => ({ id: `c${index}`, body: `comment ${index}` })),
    note: ({ locale }: { locale?: string | null }) => `note ${locale ?? ''}`,
  });
  return { todo: ({ id }: { id: string }) => todo(id), todos: ({ limit }: { limit?: number | null }) => ['1', '2', '3'].slice(0, limit ?? 3).map(todo) };
}

/** The project's client: urql over `fetch` of the server below; the cache exchange given, or urql's document cache. */
const CLIENT = `import { Client, cacheExchange, fetchExchange, type Exchange } from '@urql/core';
const g = globalThis as unknown as { __nogqlExchange?: Exchange; __nogqlFetch: typeof fetch };
export const client = new Client({
  url: 'http://localhost/graphql',
  exchanges: [g.__nogqlExchange ?? cacheExchange, fetchExchange],
  preferGetMethod: false,
  fetch: (...args) => g.__nogqlFetch(...args),
});
`;

const TSCONFIG = (paths: boolean) =>
  JSON.stringify({
    compilerOptions: {
      target: 'es2023',
      lib: ['es2023', 'dom'],
      module: 'esnext',
      moduleResolution: 'bundler',
      jsx: 'react-jsx',
      jsxImportSource: 'preact',
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      types: [],
      ...(paths ? { paths: { '@nogql/runtime': [join(sources, 'index.ts')], '@nogql/runtime/*': [join(sources, '*.ts')] } } : {}),
    },
    include: ['src'],
  });

export interface Sent {
  operation: string;
  variables: Record<string, unknown>;
}

export interface Project {
  root: string;
  backend: BackendName;
  compiler: Compiler;
  /** Every diagnostic of the project. */
  diagnostics: Diagnostic[];
  /** The requests the server got, in order. */
  sent: Sent[];
  /**
   * Compiles every module (`verify`: the development check, and the guard on) into a new
   * build, with a new client: what `load` imports of it shares its modules.
   */
  build(options: { verify: boolean; exchange?: unknown }): { load<T>(entry: string): Promise<T> };
  close(): void;
}

let builds = 0;

/** Writes a project (`files` under `src/`, with `client.ts`) and opens the compiler on it. */
export async function project(name: string, backend: BackendName, files: Record<string, string>): Promise<Project> {
  const root = join(scratch, `${name}-${backend}`);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'schema.graphql'), SDL);
  writeFileSync(join(root, 'tsconfig.json'), TSCONFIG(true));
  for (const [file, text] of Object.entries({ 'client.ts': CLIENT, ...files })) writeFileSync(join(root, 'src', file), text);
  const config = resolveConfig({ root, schema: 'schema.graphql', backend, runtime: '@nogql/runtime/preact', signals: true, keyFields: false });
  const compiler = await Compiler.create(config);
  compiler.writeSchemaModule();
  compiler.update({ created: [config.output] });
  const sent: Sent[] = [];
  const value = rootValue();
  return {
    root,
    backend,
    compiler,
    diagnostics: compiler.check().diagnostics,
    sent,
    build(options: { verify: boolean; exchange?: unknown }) {
      const out = join(root, `out-${++builds}`);
      mkdirSync(join(out, 'src'), { recursive: true });
      writeFileSync(join(out, 'tsconfig.json'), TSCONFIG(false));
      for (const file of ['graphql.ts', 'client.ts', ...Object.keys(files)]) {
        const path = join(root, 'src', file);
        const result = file === 'graphql.ts' ? undefined : compiler.transform(path, undefined, { verify: options.verify });
        const errors = result?.diagnostics.filter((diagnostic) => diagnostic.severity === 'error') ?? [];
        if (errors.length) throw new Error(errors.map((diagnostic) => `${file}:${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.message}`).join('\n'));
        const code = result?.code ?? readFileSync(path, 'utf8');
        // The runtime as this package's sources: the same modules this test imports.
        const resolved = code.replace(/(["'])@nogql\/runtime(?:\/(\w+))?\1/g, (_match, quote: string, entry: string | undefined) => `${quote}${join(sources, `${entry ?? 'index'}.ts`)}${quote}`);
        writeFileSync(join(out, 'src', file), (file.endsWith('.tsx') ? '/** @jsxImportSource preact */\n' : '') + resolved);
      }
      const g = globalThis as unknown as { __nogqlExchange?: unknown; __nogqlFetch: typeof fetch };
      g.__nogqlExchange = options.exchange;
      g.__nogqlFetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { query: string; operationName: string; variables?: Record<string, unknown> };
        sent.push({ operation: body.operationName, variables: body.variables ?? {} });
        await new Promise((resolve) => setTimeout(resolve, 10));
        const result = await graphql({ schema, source: body.query, variableValues: body.variables, rootValue: value });
        return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
      };
      setRuntimeGuard(options.verify);
      return { load: async <T,>(entry: string) => (await import(pathToFileURL(join(out, 'src', entry)).href)) as T };
    },
    close() {
      setRuntimeGuard(true);
      compiler.close();
    },
  };
}

/** Removes every project this process wrote. */
export function cleanUp(): void {
  rmSync(scratch, { recursive: true, force: true });
}
