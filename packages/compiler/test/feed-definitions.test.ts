/**
 * Feed definitions: `definePages(page, next)` at module level, read by `startPages(definition,
 * arg)` in components, `api.pages()` in loops and `api.preload()` for the first page, in
 * any module. One operation per definition, with what every reader reads.
 */
import { copyFileSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { BuildSession, Compiler, resolveConfig, why, type BackendName, type Diagnostic } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = join(here, '.scratch', `feed-definitions-${process.pid}`);

const SDL = `
enum Status { OPEN DONE }
type Query { todoPages(first: Int!, after: String, status: Status): TodoConnection! todo(id: ID!): Todo }
type Todo { id: ID! text: String! done: Boolean! status: Status! }
type TodoConnection { edges: [TodoEdge!]! pageInfo: PageInfo! }
type TodoEdge { cursor: String! node: Todo! }
type PageInfo { hasNextPage: Boolean! endCursor: String }
type Mutation { addTodo(text: String!): Todo! }
`;

const FILES: Record<string, string> = {
  'queries.ts': `import { defineQuery, definePages, type Status } from './graphql';

const SIZE = 10;

export const todo = defineQuery((query, id: string) => query.todo({ id }));

export const todoFeed = definePages(
  (query, after: string | null = null, filter: { status: Status | null } = { status: null }) =>
    query.todoPages({ first: SIZE, after, status: filter.status }),
  (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
);

/** Without an argument: the page parameter only. */
export const allTodos = definePages(
  (query, after: string | null = null) => query.todoPages({ first: SIZE, after }),
  (page) => page.pageInfo.endCursor,
);
`,
  'Feed.tsx': `import { startPages, type Status } from './graphql';
import { todoFeed } from './queries';
import { Row } from './Row';

export function Feed({ status }: { status: Status | null }) {
  const feed = startPages(todoFeed, { status }, { pollInterval: 1000 });
  return (
    <ul>
      {feed.pages.flatMap((page) => page.edges).map((edge) => <Row key={edge.cursor} todo={edge.node} />)}
      {feed.hasMore && <button onClick={() => feed.loadMore()}>more</button>}
    </ul>
  );
}
`,
  'Row.tsx': `import type { Todo } from './graphql';

export function Row({ todo }: { todo: Todo }) {
  return <li>{todo.text}</li>;
}
`,
  // Inserts into a feed of a definition: checked against what its items read (Row reads text).
  'Add.tsx': `import { startMutation, startPages, temporaryId } from './graphql';
import { todoFeed } from './queries';
import { Row } from './Row';

export function Add() {
  const feed = startPages(todoFeed, { status: null });
  const mutation = startMutation();
  const lacking = () => mutation.addTodo({ text: 'a' }, { insert: { into: feed, value: { id: temporaryId(), done: false, status: 'OPEN' } } });
  const full = () => mutation.addTodo({ text: 'b' }, { insert: { into: feed, value: { id: temporaryId(), text: 'b', done: false, status: 'OPEN' } } });
  return (
    <ul>
      {feed.pages.flatMap((page) => page.edges).map((edge) => <Row key={edge.cursor} todo={edge.node} />)}
      <button onClick={lacking}>a</button>
      <button onClick={full}>b</button>
    </ul>
  );
}
`,
  'All.tsx': `import { startPages } from './graphql';
import { allTodos } from './queries';

export function All() {
  const feed = startPages(allTodos);
  return <p>{feed.pages[0]?.edges.length}</p>;
}
`,
  'script.ts': `import { connect, type Client } from './graphql';
import { allTodos, todoFeed } from './queries';

export async function dump(client: Client) {
  const api = connect(client);
  await api.preload(todoFeed, { status: 'OPEN' });
  for await (const page of api.pages(todoFeed, { status: null })) {
    for (const edge of page.edges) console.log(edge.node.done);
  }
  for await (const { edges } of api.pages(allTodos)) console.log(edges.map((edge) => edge.node.status));
}
`,
  'errors.tsx': `import { connect, definePages, startPages, startQuery, type Client, type PagesDefinition, type TodoConnection } from './graphql';
import { todo, todoFeed } from './queries';

export function Wrong() {
  const one = startQuery(todoFeed, { status: null });
  const many = startPages(todo, '1');
  return <p>{String(one)}{String(many)}</p>;
}

export async function wrong(client: Client, given: PagesDefinition<TodoConnection, [{ status: null }]>) {
  const api = connect(client);
  await api.fetch(todoFeed, { status: null });
  for await (const page of api.pages(todo, '1')) console.log(page);
  for await (const page of api.pages(given, { status: null })) console.log(page.edges.length);
}

export function make() {
  return definePages((query, after: string | null = null) => query.todoPages({ first: 2, after }), (page) => page.pageInfo.endCursor);
}

const page = (query: never) => query;
export const notInline = definePages(page, () => null);

export const tooMany = definePages(
  (query, after: string | null = null, first = 2, last = 3) => query.todoPages({ first: first + last, after }),
  (page) => page.pageInfo.endCursor,
);

let size = 2;
export const changing = definePages(
  (query, after: string | null = null) => query.todoPages({ first: size, after }),
  (page) => page.pageInfo.endCursor,
);
export function grow() {
  size++;
}
`,
};

/** A project of `files` under `src/` in a directory of its own. */
function write(name: string, files: Record<string, string>): string {
  const root = join(scratch, name);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'schema.graphql'), SDL);
  writeFileSync(
    join(root, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'es2023',
        lib: ['es2023', 'dom'],
        module: 'esnext',
        jsx: 'react-jsx',
        moduleResolution: 'bundler',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: [],
      },
      include: ['src'],
    }),
  );
  copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
  for (const [file, text] of Object.entries(files)) writeFileSync(join(root, 'src', file), text);
  return root;
}

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe.each<BackendName>(['typescript', 'tsrs'])('feed definitions on %s', (backend) => {
  let compiler: Compiler;
  let root: string;
  const src = (file: string) => join(root, 'src', file);
  const show = (diagnostics: readonly Diagnostic[]) =>
    diagnostics.map(
      (diagnostic) =>
        `${diagnostic.file.slice(root.length + 5)}:${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`,
    );

  beforeAll(async () => {
    root = write(backend, FILES);
    const config = resolveConfig({ root, schema: 'schema.graphql', backend });
    compiler = await Compiler.create(config);
  }, compileLimit(27));
  afterAll(() => compiler?.close());

  const operation = (name: string) => compiler.check().operations.find((candidate) => candidate.name === name)!;

  it('builds one operation from what every reader reads, in any module and through any reader form', () => {
    // The page function's own reads, the component's (cursor), the row's (text), the script's loops (done, status).
    expect(operation('queries_todoFeedPagesQuery').document).toMatchInlineSnapshot(`
      "query queries_todoFeedPagesQuery($after: String, $status: Status) {
        todoPages_4c2f651e: todoPages(after: $after, first: 10, status: $status) {
          __typename
          edges {
            __typename
            cursor
            node {
              __typename
              done
              id
              ...Row_todo
            }
          }
          pageInfo {
            __typename
            endCursor
            hasNextPage
          }
        }
      }

      fragment Row_todo on Todo {
        __typename
        id
        text
      }
      "
    `);
    expect(operation('queries_allTodosPagesQuery').document).toMatchInlineSnapshot(`
      "query queries_allTodosPagesQuery($after: String) {
        todoPages_2e050dfb: todoPages(after: $after, first: 10) {
          __typename
          edges {
            __typename
            node {
              __typename
              id
              status
            }
          }
          pageInfo {
            __typename
            endCursor
          }
        }
      }
      "
    `);
    expect(
      compiler
        .check()
        .operations.filter((candidate) => candidate.name.includes('PagesQuery'))
        .map((candidate) => candidate.name)
        .sort(),
    ).toEqual([
      'errors_changingPagesQuery',
      'errors_makePagesQuery',
      'queries_allTodosPagesQuery',
      'queries_todoFeedPagesQuery',
    ]);
  });

  it('compiles a feed definition into plain data: the operation, the variables of a page for an argument, and both functions', () => {
    const { code, diagnostics } = compiler.transform(src('queries.ts'))!;
    expect(diagnostics).toEqual([]);
    expect(code!.slice(code!.indexOf('export const todoFeed'))).toMatchInlineSnapshot(`
      "export const todoFeed = { artifact: $tactiql_queries_todoFeedPagesQuery, arity: 1, variables: ($tactiql_param: string | null = null, filter: { status: Status | null } = { status: null }) => [{ after: $tactiql_param, status: filter.status }, $tactiql_param], read: (query, after: string | null = null, filter: { status: Status | null } = { status: null }) =>
          query.todoPages_4c2f651e, next: (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null), pages: true };

      /** Without an argument: the page parameter only. */
      export const allTodos = { artifact: $tactiql_queries_allTodosPagesQuery, arity: 0, variables: ($tactiql_param: string | null = null) => [{ after: $tactiql_param }, $tactiql_param], read: (query, after: string | null = null) => query.todoPages_2e050dfb, next: (page) => page.pageInfo.endCursor, pages: true };
      "
    `);
    // Readers are left as written: the definition carries its operation.
    expect(compiler.transform(src('Feed.tsx'))?.code ?? readFileSync(src('Feed.tsx'), 'utf8')).toContain(
      'startPages(todoFeed, { status }, { pollInterval: 1000 })',
    );
  });

  it("names the definition's operation in why for a read of a page", () => {
    const lines = readFileSync(src('script.ts'), 'utf8').split('\n');
    const line = lines.findIndex((text) => text.includes('edge.node.done')) + 1;
    const result = why(compiler, src('script.ts'), line, lines[line - 1]!.indexOf('done') + 1)!;
    expect(result.read?.text).toBe('edge.node.done');
    expect(result.operations.map((inclusion) => [inclusion.operation.name, inclusion.path.join('.')])).toEqual([
      ['queries_todoFeedPagesQuery', expect.stringMatching(/^todoPages_\w+\.edges\.node\.done$/)],
    ]);
  });

  it('reports a feed definition run for one result, a definition read page by page, one made in a function, and the rest', () => {
    const { diagnostics } = compiler.transform(src('errors.tsx'))!;
    expect(show(diagnostics)).toMatchInlineSnapshot(`
      [
        "errors.tsx:18:10 TACTIQL1090",
        "errors.tsx:22:26 TACTIQL1090",
        "errors.tsx:25:51 TACTIQL1091",
        "errors.tsx:31:68 TACTIQL1092",
        "errors.tsx:5:15 TACTIQL1150",
        "errors.tsx:6:16 TACTIQL1150",
        "errors.tsx:12:9 TACTIQL1150",
        "errors.tsx:13:28 TACTIQL1150",
        "errors.tsx:14:38 TACTIQL1095",
      ]
    `);
    expect(diagnostics.map((diagnostic) => `${diagnostic.code} ${diagnostic.message}`)).toMatchInlineSnapshot(`
      [
        "TACTIQL1090 A definition is a module-level const: export const feed = definePages((query, after = null) => ..., next). The binding names the operation, and every reader in the project finds it by that name; one made inside a function, a component or a factory would be a new definition each time it runs. Move it to the top level of a module and pass what changes as its argument.",
        "TACTIQL1090 definePages() takes two functions written inline: the page, (query, after = null, arg) => query.field({ ..., after }), and the parameter of the page after one, (page) => ... or null. The compiler builds the operation from the first one and computes its variables per page, so it has to see both.",
        "TACTIQL1091 The page function of definePages() must be a plain function of at most 3 parameters, (query, after, arg): the query root, the page parameter and at most one argument, without rest parameters, async or function*. Pass several values as one object: (query, after = null, { status, first }: Filter) => ....",
        "TACTIQL1092 "size" must be known when the definition "changing" runs, from its page parameter ("after"), its argument and module constants alone, and "size" is neither. A definition runs outside components, so state, signals and stores are not there to read: pass the value as the argument, (query, after = null, { size }) => ..., and give it where the definition is run: startPages(definition, { size }), api.pages(definition, { size }). Of calls, only the language's conversions of primitives (Number(x), text.trim()).",
        "TACTIQL1150 "todoFeed" is a feed definition (definePages()), read page by page, and startQuery() runs a definition for one result. Read its pages: startPages(todoFeed, arg) in a component, for await (const page of api.pages(todoFeed, arg)) elsewhere, api.preload(todoFeed, arg) for its first page.",
        "TACTIQL1150 "todo" is a definition of one result (defineQuery()), and startPages() reads a feed definition page by page. Run it with startQuery(todo, arg), or define the list with definePages((query, after = null) => query.field({ ..., after }), next).",
        "TACTIQL1150 "todoFeed" is a feed definition (definePages()), read page by page, and api.fetch() runs a definition for one result. Read its pages: startPages(todoFeed, arg) in a component, for await (const page of api.pages(todoFeed, arg)) elsewhere, api.preload(todoFeed, arg) for its first page.",
        "TACTIQL1150 "todo" is a definition of one result (defineQuery()), and api.pages() reads a feed definition page by page. Run it with api.fetch(todo, arg), or define the list with definePages((query, after = null) => query.field({ ..., after }), next).",
        "TACTIQL1095 api.pages() runs a definition, and the compiler cannot tell which one "given" is, so what is read from its result would not be fetched. Pass a definition by its name, as it is declared or imported: export const feed = definePages(...), then api.pages(feed, arg).",
      ]
    `);
  });

  it("checks a value inserted into a feed of a definition against what the feed's items read", () => {
    const diagnostics = compiler.check().diagnostics.filter((diagnostic) => diagnostic.file.endsWith('/Add.tsx'));
    expect(diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code}: ${diagnostic.message}`)).toEqual([
      expect.stringMatching(
        /^8 TACTIQL1129: The value addTodo\(\) inserts into feed has no "text", which Row_todo \(Row\.tsx:\d+\) reads on each Todo of that list/,
      ),
    ]);
  });

  it(
    'compiles the definition again when a reader in another module changes what it reads',
    { timeout: compileLimit(10) },
    async () => {
      const session = new BuildSession({ config: { schema: 'schema.graphql', backend } });
      const copy = write(`${backend}-session`, FILES);
      const file = (name: string) => join(copy, 'src', name);
      await session.start(copy, { serve: false, production: false });
      try {
        const definition = () =>
          session.transform(file('queries.ts'), readFileSync(file('queries.ts'), 'utf8'))!.code ?? '';
        expect(definition()).toMatch(/fragment Row_todo on Todo \{\\n  __typename\\n  id\\n  text\\n\}/);
        writeFileSync(
          file('Row.tsx'),
          readFileSync(file('Row.tsx'), 'utf8').replace('{todo.text}', '{todo.text} {todo.status}'),
        );
        utimesSync(file('Row.tsx'), Date.now() / 1000 + 10, Date.now() / 1000 + 10);
        const affected = session.rebuild().map((path) => path.slice(copy.length + 5));
        expect(affected).toContain('queries.ts');
        expect(definition()).toMatch(/fragment Row_todo on Todo \{\\n  __typename\\n  id\\n  status\\n  text\\n\}/);
      } finally {
        session.close();
      }
    },
  );
});
