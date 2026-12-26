/**
 * Compiled fixtures of the compiler's test app, rendered with React on the server
 * against a GraphQL executor: what a compiled program sends, and whether every read
 * finds its field, with the development guard and the argument check (`verify`) on.
 */
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, subscriptionExchange } from '@urql/core';
import { buildSchema, execute, GraphQLSchema, parse } from 'graphql';
import { Compiler, resolveConfig, type BackendName, type Diagnostic } from '../../compiler/src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
export const app = join(here, '../../compiler/test/fixtures/app');
const scratch = join(here, '.scratch', `compiled-${process.pid}`);
const declared = buildSchema(readFileSync(join(app, 'schema.graphql'), 'utf8'));
// The fixture schema declares @defer for `<Later>`; graphql-js's execute() refuses a schema with
// it. This executor answers in one piece, so it runs against the schema without the directive.
const schema = new GraphQLSchema({
  ...declared.toConfig(),
  directives: declared.getDirectives().filter((directive) => directive.name !== 'defer' && directive.name !== 'stream'),
});

/** The server's data: a viewer, a few todos and their authors. */
export function rootValue() {
  const user = (n: number) => ({
    __typename: 'User',
    id: `u${n}`,
    name: `user ${n}`,
    avatar: ({ size }: { size: number }) => `avatar-${size}`,
    todos: () => (n === 0 ? [todo('1')] : []),
    // Three todos of each user, page by page: a list that belongs to its user.
    todoPages: ({ first, after }: { first: number; after?: string | null }) => {
      const ids = [`${n}1`, `${n}2`, `${n}3`];
      const start = after ? ids.indexOf(after) + 1 : 0;
      const edges = ids.slice(start, start + first).map((id) => ({ cursor: id, node: todo(id) }));
      return { edges, pageInfo: { hasNextPage: start + first < ids.length, endCursor: edges.at(-1)?.cursor ?? null } };
    },
  });
  const todo = (id: string) => ({
    __typename: 'Todo',
    id,
    text: `todo ${id}`,
    done: id === '2',
    author: user(Number(id)),
    tags: ['a'],
    note: ({ locale }: { locale?: string | null }) => `note ${id} ${locale ?? '-'}`,
    comments: ({ first }: { first?: number | null }) =>
      Array.from({ length: first ?? 2 }, (_, index) => ({
        id: `c${index}`,
        body: `comment ${index}`,
        author: user(9),
      })),
  });
  return {
    todo: ({ id }: { id: string }) => todo(id),
    node: ({ id }: { id: string }) => (id.startsWith('u') ? user(Number(id.slice(1))) : todo(id)),
    search: () => [todo('1'), user(2)],
    todos: ({ limit }: { limit?: number | null }) => ['1', '2', '3'].slice(0, limit ?? undefined).map(todo),
    viewer: () => user(0),
  };
}

export interface Sent {
  operation: string;
  variables: Record<string, unknown>;
}

/** A client that runs every operation against the fixture schema, recording what it sent. */
export function executorClient(sent: Sent[]): Client {
  const exchange = subscriptionExchange({
    enableAllOperations: true,
    forwardSubscription: (request) => ({
      subscribe(sink) {
        const variables = (request.variables ?? {}) as Record<string, unknown>;
        const query = request.query ?? '';
        sent.push({ operation: /^\w+ (\w+)/.exec(query)?.[1] ?? '?', variables });
        Promise.resolve().then(() => {
          // An executor that throws must fail the render, not leave it waiting for good.
          try {
            sink.next(
              execute({ schema, document: parse(query), rootValue: rootValue(), variableValues: variables }) as never,
            );
          } catch (error) {
            sink.next({
              errors: [{ message: `the test's executor threw: ${String((error as Error)?.message ?? error)}` }],
            } as never);
          }
          sink.complete();
        });
        return { unsubscribe() {} };
      },
    }),
  });
  return new Client({ url: 'http://localhost/graphql', exchanges: [exchange] });
}

/**
 * The compiler on the test app, or, with `only`, on a project of those directories of its `src` alone (its schema and
 * tsconfig, the same paths under `src`): for modules whose output does not depend on the rest of the app, without the
 * analysis of a thousand other operations.
 */
export function fixtureCompiler(backend: BackendName, only?: readonly string[]) {
  let root = app;
  if (only) {
    root = join(scratch, `project-${backend}`);
    rmSync(root, { recursive: true, force: true });
    for (const file of ['schema.graphql', 'tsconfig.json']) cpSync(join(app, file), join(root, file));
    for (const dir of only) cpSync(join(app, 'src', dir), join(root, 'src', dir), { recursive: true });
  }
  return Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false }));
}

// Report errors in the directory under test, but also emit the modules it imports.
export function compileFixtures(compiler: Compiler, dir: string, ...also: string[]) {
  const base = join(scratch, compiler.backend.name);
  const src = join(compiler.config.root, 'src');
  const out = join(base, dir);
  rmSync(out, { recursive: true, force: true });
  const errors: Diagnostic[] = [];
  const walk = (path: string): string[] =>
    statSync(path).isDirectory() ? readdirSync(path).flatMap((name) => walk(join(path, name))) : [path];
  for (const path of [dir, ...also]) {
    for (const file of walk(join(src, path))) {
      if (!/\.tsx?$/.test(file) || file.endsWith('.d.ts')) continue;
      const result = compiler.transform(file, undefined, { verify: true });
      if (path === dir)
        errors.push(...(result?.diagnostics ?? []).filter((diagnostic) => diagnostic.severity === 'error'));
      const code = (result?.code ?? readFileSync(file, 'utf8'))
        .replace(/from\s*(['"])(?:\.\.\/)+graphql\1/g, `from ${JSON.stringify(join(here, 'compiledGraphql.ts'))}`)
        .replace(/from\s*"@tactiql\/runtime"/g, `from ${JSON.stringify(join(here, '../src/index.ts'))}`)
        .replace(/from\s*(['"])@preact\/signals\1/g, `from ${JSON.stringify(join(here, 'compiledSignals.ts'))}`);
      const target = join(base, relative(src, file));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, code);
    }
  }
  return { out, errors };
}

export function cleanCompiled(): void {
  rmSync(scratch, { recursive: true, force: true });
}
