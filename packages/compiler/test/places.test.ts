/**
 * Options that name a place, `insert.into` and `remove.from`, are not data handed to the
 * mutation: nothing is read "from" them, whatever the options are typed as. In a project
 * where `@tactiql/runtime`'s types do not resolve (plain JavaScript, a project without the
 * runtime installed yet) the options are `any`, which is where code that serializes data
 * (TACTIQL1096) would otherwise see them. Data passed as a mutation's argument is data: serialized whole there, it is
 * TACTIQL1351, as the object holds only what the query selected (no `text`, and a `__typename` the input does not take).
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BackendName } from '../src/checker/backend.ts';
import { Compiler, resolveConfig, type Diagnostic } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const SDL = `
type Query {
  todo(id: ID!): Todo
  search(text: String!): [SearchResult!]!
  todoPages(first: Int!, after: String): TodoConnection!
}
type Todo { id: ID! text: String! comments(first: Int): [Comment!]! }
type Comment { id: ID! body: String! }
type User { id: ID! name: String! }
union SearchResult = Todo | User
type TodoConnection { edges: [TodoEdge!]! pageInfo: PageInfo! }
type TodoEdge { cursor: String! node: Todo! }
type PageInfo { hasNextPage: Boolean! endCursor: String }
input TodoInput { id: ID! text: String }
type Mutation {
  addTodo(text: String!): Todo!
  addComment(todoId: ID!, body: String!): Comment!
  deleteTodo(id: ID!): Boolean!
  updateTodo(input: TodoInput!): Todo
}
`;

const FILES: Record<string, string> = {
  // Nothing is read from these lists but how many items they have.
  'Places.tsx': `import { startMutation, startPages, startQuery, temporaryId } from './graphql';

export function Places({ text, first, id }: { text: string; first: number; id: string }) {
  const query = startQuery();
  const mutation = startMutation();
  const feed = startPages(
    (root, after: string | null = null) => root.todoPages({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
  );
  const run = () => {
    mutation.addTodo({ text }, { insert: { into: query.search({ text }), value: { __typename: 'Todo', id: temporaryId(), text } } });
    mutation.addComment({ todoId: id, body: text }, { insert: { into: query.todo({ id })?.comments({ first }), value: { id: temporaryId(), body: text } } });
    mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text } } });
    mutation.deleteTodo({ id }, { remove: { from: feed, value: { __typename: 'Todo', id } } });
  };
  return [query.search({ text }).length, query.todo({ id })?.comments({ first }).length, feed.pages.length, run];
}
`,
  // A mutation's argument is data: what it sends is what is read of it.
  'Sends.tsx': `import { startMutation, startQuery } from './graphql';

export function Sends({ id }: { id: string }) {
  const query = startQuery();
  const mutation = startMutation();
  const todo = query.todo({ id });
  return () => todo && mutation.updateTodo({ input: JSON.parse(JSON.stringify(todo)) });
}
`,
};

describe.each<BackendName>(['typescript', 'tsrs'])('options that name a place, on %s', (backend) => {
  let compiler: Compiler;
  let root: string;
  let diagnostics: Diagnostic[];
  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-places-')));
    mkdirSync(join(root, 'src'));
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    writeFileSync(join(root, 'schema.graphql'), SDL);
    writeFileSync(
      join(root, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'es2023',
          module: 'esnext',
          moduleResolution: 'bundler',
          jsx: 'react-jsx',
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          types: [],
        },
        include: ['src'],
      }),
    );
    for (const [name, text] of Object.entries(FILES)) writeFileSync(join(root, 'src', name), text);
    const config = resolveConfig({ root, schema: 'schema.graphql', backend });
    compiler = await Compiler.create(config);
    diagnostics = compiler.check().diagnostics;
  });
  afterAll(() => {
    compiler?.close();
    rmSync(root, { recursive: true, force: true });
  });

  const of = (file: string) =>
    diagnostics
      .filter((diagnostic) => diagnostic.file.endsWith(file))
      .map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`);

  it('does not take insert.into or remove.from for data the mutation serializes, in any spelling', () => {
    // (Without the runtime's types a feed cannot be told apart: TACTIQL1127 and TACTIQL1126 say so.)
    expect(of('Places.tsx').filter((row) => row.endsWith('TACTIQL1096') || row.endsWith('TACTIQL1351'))).toEqual([]);
  });

  it('refuses data serialized whole into a mutation argument, asking for the fields by name', () => {
    // (Was the TACTIQL1096 warning until JSON.stringify() of schema data became TACTIQL1351: the mutation would get the
    // fields the query happened to select, so the fix, `{ id: todo.id, text: todo.text }`, is the page's to write.)
    expect(of('Sends.tsx')).toEqual(['7 TACTIQL1351']);
  });
});
