/**
 * `insert: { into }` and `remove: { from }` take a live feed (`api.live()` of a feed
 * definition), as they take what `startPages()` returns: typed by the generated module against
 * the runtime's types, on React and on Preact.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { generateSchemaModule } from '../../compiler/src/codegen.ts';
import { SchemaModel } from '../../compiler/src/schema.ts';
import { compileLimit } from '../../../vitest.shared.ts';

const tsc = join(import.meta.dirname, '..', '..', '..', 'node_modules', 'typescript', 'bin', 'tsc');
const sources = join(import.meta.dirname, '..', 'src');
const scratch = join(import.meta.dirname, '.scratch', `live-feed-types-${process.pid}`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const SDL = `
type Query { todoPages(first: Int!, after: String): TodoConnection! }
type Todo { id: ID!  text: String! }
type TodoConnection { edges: [TodoEdge!]!  pageInfo: PageInfo! }
type TodoEdge { cursor: String!  node: Todo! }
type PageInfo { hasNextPage: Boolean!  endCursor: String }
type Mutation { addTodo(text: String!): Todo!  removeTodo(id: ID!): Todo }
`;

const CHECK = `import { Client } from '@urql/core';
import { connect, definePages, temporaryId } from './graphql.ts';

const api = connect(new Client({ url: '/graphql', exchanges: [] }));
const todos = definePages(
  (query, after: string | null = null) => query.todoPages({ first: 2, after }),
  (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
);
const live = api.live(todos);
api.mutation.addTodo({ text: 'a' }, { insert: { into: live, value: { id: temporaryId(), text: 'a' } } });
api.mutation.addTodo({ text: 'a' }, { insert: { into: live, value: { id: temporaryId(), text: 'a' }, at: 'start' } });
const todo = live.pages.value[0]!.edges[0]!.node;
api.mutation.removeTodo({ id: todo.id }, { remove: { from: live, value: todo } });

// @ts-expect-error: pages that are neither a list nor a signal of one.
api.mutation.addTodo({ text: 'a' }, { insert: { into: { pages: { value: 1 }, loadMore: async () => {} }, value: { id: temporaryId(), text: 'a' } } });
`;

it.each(['react', 'preact'] as const)('a live feed is a list to insert into and remove from (%s)', (framework) => {
  const dir = join(scratch, framework);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'graphql.ts'), generateSchemaModule(SchemaModel.fromSDL(SDL), { runtime: `@tactiql/runtime/${framework}`, signals: true }));
  writeFileSync(join(dir, 'check.ts'), CHECK);
  const path = (file: string) => [relative(dir, join(sources, file)).replaceAll('\\', '/')];
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      strict: true, target: 'es2023', lib: ['es2023', 'dom'], module: 'esnext', moduleResolution: 'bundler', jsx: 'react-jsx',
      noEmit: true, skipLibCheck: true, types: [], allowImportingTsExtensions: true,
      paths: { '@tactiql/runtime': path('index.ts'), '@tactiql/runtime/*': path('*.ts') },
    },
    include: ['check.ts', 'graphql.ts'],
  }));
  let output = '';
  try {
    output = execFileSync(process.execPath, [tsc, '-p', join(dir, 'tsconfig.json')], { cwd: dir, encoding: 'utf8' });
  } catch (error) {
    output = String((error as { stdout?: string }).stdout ?? error);
  }
  // Ours only: the runtime's sources are checked by its own build.
  expect(output.split('\n').filter((line) => /^(check|graphql)\.ts\(/.test(line))).toEqual([]);
}, compileLimit(15));
