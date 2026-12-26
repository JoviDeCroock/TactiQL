/**
 * The development check of hoisted arguments, as compiled code of a development build
 * runs it: a field read with hoisted arguments reads its key through
 * `verifyArguments`, which compares the values the source computes at the read with
 * the variables the operation was started with. The same scenarios run in React and
 * Preact (`react-pages.test.ts`, `preact-pages.test.ts`).
 */
import { Client, cacheExchange, fetchExchange, mapExchange } from '@urql/core';
import { afterEach, expect, it } from 'vitest';
import { setRuntimeGuard } from '../src/guard.ts';
import type { OperationArtifact, Pages } from '../src/index.ts';
import type { NextCallback, PageCallback, PageVariables } from '../src/pages.ts';
import { createServer, gate, until, type Bindings, type View } from './scenarios.ts';
import { lookUntil } from '../../../vitest.shared.ts';

type Verify = (
  receiver: unknown,
  key: string,
  roots: readonly (string | readonly string[])[],
  paths: readonly string[],
  args: unknown,
) => string;

interface Todo {
  id: string;
  text: string;
}
interface Connection {
  edges: { cursor: string; node: Todo }[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

/** `startQuery().todos({ limit: props.limit })`, compiled. */
const todosQuery: OperationArtifact = {
  kind: 'query',
  name: 'TodosQuery',
  id: 'todos',
  document: 'query TodosQuery($limit: Int) { todos_10fafee0: todos(limit: $limit) { __typename id text } }',
  typenames: ['Todo'],
};

/** `show ? startQuery().todos({ limit: 1 }) : []`, compiled with the guard hoisted. */
const guardedQuery: OperationArtifact = {
  kind: 'query',
  name: 'GuardedQuery',
  id: 'guarded',
  document:
    'query GuardedQuery($show: Boolean!) { todos_75e19de9: todos(limit: 1) @include(if: $show) { __typename id text } }',
  typenames: ['Todo'],
  verify: { conditions: { todos_75e19de9: ['show'] } },
};

/** `startPages((query, after: string | null = null) => query.todoPages({ first: 2, after, prefix }), ...)`. */
const feedQuery: OperationArtifact = {
  kind: 'query',
  name: 'FeedQuery',
  id: 'feed',
  document:
    'query FeedQuery($first: Int!, $after: String, $prefix: String) { todoPages_0c2d9e1a: todoPages(first: $first, after: $after, prefix: $prefix) { __typename ' +
    'edges { __typename cursor node { __typename id text } } pageInfo { __typename hasNextPage endCursor } } }',
  typenames: ['Todo'],
};

export function verifyScenarios(view: View, bindings: Bindings & { verifyArguments: unknown }): void {
  const { h, Suspense, Boundary } = view;
  const startQuery = bindings.startQuery as (
    artifact: OperationArtifact,
    variables?: object,
    options?: object,
  ) => Record<string, unknown>;
  const startPages = bindings.startPages as <T>(
    artifact: OperationArtifact,
    variables: PageVariables,
    page: PageCallback,
    next: NextCallback,
  ) => Pages<T>;
  const verify = bindings.verifyArguments as Verify;

  const app = (client: Client, child: unknown) =>
    h(
      bindings.Provider,
      { value: client },
      h(Boundary, null, h(Suspense, { fallback: h('p', null, 'Loading') }, child)),
    );
  const start = (child: unknown) => {
    const server = createServer();
    view.render(app(server.client(), child));
    return server;
  };

  afterEach(() => {
    setRuntimeGuard(true);
    view.unmount();
  });

  /** A component whose limit changes after the query starts, through code the compiler cannot see. */
  function Changing(props: { settings: { limit: number }; change: (settings: { limit: number }) => void }) {
    const query = startQuery(todosQuery, { limit: props.settings.limit });
    props.change(props.settings);
    const todos = query[
      verify(query, 'todos_10fafee0', ['TodosQuery'], ['limit', 'limit'], { limit: props.settings.limit })
    ] as Todo[];
    return h('p', null, todos.map((todo) => todo.text).join(','));
  }

  it('throws where a hoisted argument changed after the query started, naming both values', async () => {
    // The limit goes between two values, so there are two queries to answer: one that grew on every render would start
    // a new query each time, and show the error only where React waits long enough between renders for an answer.
    start(
      h(Changing, {
        settings: { limit: 2 },
        change: (settings: { limit: number }) => void (settings.limit = 5 - settings.limit),
      }),
    );
    await until(() =>
      expect(view.text()).toMatch(
        /^error: tactiql: "todos" is read from the data of TodosQuery with limit = \d+, but TodosQuery was started with \$limit = \d+ for it: the value changed after that/,
      ),
    );
  });

  it('passes values that did not change, through re-renders with other variables, and is off with the guard', async () => {
    const server = createServer();
    const client = server.client();
    const tree = (limit: number) => app(client, h(Changing, { settings: { limit }, change: () => {} }));
    view.render(tree(2));
    await until(() => expect(view.text()).toBe('t1,t2'));
    view.render(tree(3));
    await until(() => expect(view.text()).toBe('t1,t2,t3'));
    view.render(tree(1));
    await until(() => expect(view.text()).toBe('t1'));
    view.unmount();

    // Off, the guard lets through a render whose limit changed after the query started.
    // The limit changes once: Preact renders the component again after it commits (urql's
    // hook catching up with the result), which starts the query with the changed limit, and
    // a limit that changed on every render would start a new query each time.
    setRuntimeGuard(false);
    let changed = false;
    const changeOnce = (settings: { limit: number }) => {
      if (!changed) settings.limit++;
      changed = true;
    };
    start(h(Changing, { settings: { limit: 2 }, change: changeOnce }));
    await until(() => expect(view.text()).toMatch(/^t1,t2(,t3)?$/));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(view.text()).toMatch(/^t1,t2(,t3)?$/);
  });

  it('does not check reads on data kept from earlier variables (keepPrevious)', async () => {
    function Kept(props: { limit: number }) {
      const query = startQuery(todosQuery, { limit: props.limit }, { keepPrevious: true });
      const todos = query[
        verify(query, 'todos_10fafee0', ['TodosQuery'], ['limit', 'limit'], { limit: props.limit })
      ] as Todo[];
      return h('p', null, todos.map((todo) => todo.text).join(','));
    }
    const server = createServer();
    const client = server.client();
    view.render(app(client, h(Kept, { limit: 2 })));
    await until(() => expect(view.text()).toBe('t1,t2'));
    const held = gate();
    server.hold = () => held.promise;
    const asked = server.requests.length;
    // The limit is 3 now, and the data on screen was fetched with 2: no error. The answer is
    // held until the test has looked.
    view.render(app(client, h(Kept, { limit: 3 })));
    await until(() => expect(server.requests.length).toBe(asked + 1));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(view.text()).toBe('t1,t2');
    held.release();
    await until(() => expect(view.text()).toBe('t1,t2,t3'));
  });

  it('says that a condition changed when a field selected under it is missing', async () => {
    // Each render changes its own copy: React renders again once before giving up.
    function Guarded(props: { show: boolean }) {
      const settings = { show: props.show };
      const query = startQuery(guardedQuery, { show: settings.show });
      settings.show = true;
      return h(
        'p',
        null,
        settings.show ? (query.todos_75e19de9 as Todo[]).map((todo) => todo.text).join(',') : 'hidden',
      );
    }
    start(h(Guarded, { show: false }));
    await until(() =>
      expect(view.text()).toMatch(
        /^error: tactiql: "todos_75e19de9" was read from the data of GuardedQuery.*only under a condition, and GuardedQuery was started with \$show = false/,
      ),
    );
  });

  it('compares each page with the variables it was loaded with', async () => {
    function Feed(props: { prefix?: string }) {
      const feed = startPages<Connection>(
        feedQuery,
        (after = null) => [{ first: 2, after, prefix: props.prefix }, after],
        (query, after) =>
          (query as Record<string, Connection>)[
            verify(
              query,
              'todoPages_0c2d9e1a',
              ['FeedQuery'],
              ['first', 'first', 'after', 'after', 'prefix', 'prefix'],
              { first: 2, after, prefix: props.prefix },
            )
          ],
        (page) => ((page as Connection).pageInfo.hasNextPage ? (page as Connection).pageInfo.endCursor : undefined),
      );
      seen = feed as Pages<unknown>;
      return h(
        'p',
        null,
        feed.pages
          .flatMap((page) => page.edges)
          .map((edge) => edge.node.text)
          .join(','),
      );
    }
    let seen: Pages<unknown> | undefined;
    start(h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2'));
    await seen!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4'));
  });

  it('checks a fragment read on an object a cache hands out at two places by the arguments of either place', async () => {
    // `Row(data.left[0], 1)` and `Row(data.right[0], 2)`: the fragment's `size` is bound to $a at `left` and to $b at `right`.
    const shared: OperationArtifact = {
      kind: 'query',
      name: 'SharedQuery',
      id: 'shared',
      document:
        'query SharedQuery($a: Int, $b: Int) { left: todos(limit: $a) { __typename id text } right: todos(limit: $b) { __typename id text } }',
      verify: {
        spreads: {
          Row_todo: [
            { path: ['left'], args: { size: { variable: 'a' } } },
            { path: ['right'], args: { size: { variable: 'b' } } },
          ],
        },
      },
    };
    const row = { __typename: 'Todo', id: 'one', text: 'shared' };
    const client = new Client({
      url: 'http://localhost/graphql',
      // A normalized cache gives the same entity the same object wherever it is in the response.
      exchanges: [
        mapExchange({
          onResult: (result) => (result.data ? { ...result, data: { left: [row], right: [row] } } : result),
        }),
        fetchExchange,
      ],
      fetch: async () => Response.json({ data: { left: [row], right: [row] } }),
      preferGetMethod: false,
    });
    function Shared(props: { a: number; b: number; read: [number, number] }) {
      const data = startQuery(shared, { a: props.a, b: props.b }) as { left: Todo[]; right: Todo[] };
      const Row = (todo: Todo, size: number) =>
        todo[verify(todo, 'text', [['Row_todo', '']], ['size', 'size'], { size }) as 'text'];
      return h('p', null, `${Row(data.left[0]!, props.read[0])} and ${Row(data.right[0]!, props.read[1])}`);
    }
    view.render(app(client, h(Shared, { a: 1, b: 2, read: [1, 2] })));
    await until(() => expect(view.text()).toBe('shared and shared'));
    // Arguments that are those of neither place still throw.
    view.render(app(client, h(Shared, { a: 1, b: 2, read: [3, 2] })));
    await until(() =>
      expect(view.text()).toMatch(
        /^error: tactiql: "text" is read from the data of SharedQuery at left\.0 with size = 3/,
      ),
    );
  });

  it('compares a file sent in a multipart request with the file at the read', async () => {
    const uploads: OperationArtifact = {
      kind: 'query',
      name: 'UploadQuery',
      id: 'upload',
      document: 'query UploadQuery($file: Upload!) { todos_1: todos(file: $file) { __typename id text } }',
    };
    const first = new File(['first'], 'first.txt', { type: 'text/plain', lastModified: 1 });
    const sent: string[] = [];
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [cacheExchange, fetchExchange],
      fetch: async (_url, init) => {
        sent.push(await ((init?.body as FormData).get('0') as File).text());
        return Response.json({ data: { todos_1: [{ __typename: 'Todo', id: 'one', text: 'data' }] } });
      },
      preferGetMethod: false,
    });
    function Upload(props: { file: File; read: File }) {
      const data = startQuery(uploads, { file: props.file });
      const todos = data[verify(data, 'todos_1', ['UploadQuery'], ['file', 'file'], { file: props.read })] as Todo[];
      return h('p', null, todos.map((todo) => todo.text).join(','));
    }
    // The same file, or a copy of it, passes.
    view.render(
      app(
        client,
        h(Upload, { file: first, read: new File(['first'], 'first.txt', { type: 'text/plain', lastModified: 1 }) }),
      ),
    );
    await until(() => expect(view.text()).toBe('data'));
    expect(sent[0]).toBe('first');
    view.unmount();
    view.render(
      app(
        client,
        h(Upload, { file: first, read: new File(['second'], 'second.txt', { type: 'text/plain', lastModified: 2 }) }),
      ),
    );
    await until(() =>
      expect(view.text()).toMatch(
        /^error: tactiql: "todos_1" is read from the data of UploadQuery with file = "\[file second\.txt \(6 bytes, text\/plain/,
      ),
    );
  });

  it('compares a page with the variables it was sent with when an object argument changes in place while it loads', async () => {
    /** `startPages((query, offset = 0) => query.todos({ limit: 1, offset, filter: props.filter }), ...)`, compiled. */
    const filtered: OperationArtifact = {
      kind: 'query',
      name: 'FilteredQuery',
      id: 'filtered',
      document:
        'query FilteredQuery($offset: Int, $filter: TodoFilter) { todos_1: todos(limit: 1, offset: $offset, filter: $filter) { __typename id text } }',
      typenames: ['Todo'],
    };
    let release: (() => void) | undefined;
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [fetchExchange],
      preferGetMethod: false,
      fetch: async (_url, init) => {
        const { variables } = JSON.parse(String(init?.body)) as {
          variables: { offset: number; filter: { done: boolean } };
        };
        if (variables.offset === 1) await new Promise<void>((resolve) => (release = resolve));
        const text = `${variables.filter.done ? 'done' : 'open'}${variables.offset + 1}`;
        return Response.json({ data: { todos_1: [{ __typename: 'Todo', id: String(variables.offset + 1), text }] } });
      },
    });
    const props = { filter: { done: false } };
    let seen: Pages<Todo[]> | undefined;
    function Feed() {
      const feed = startPages<Todo[]>(
        filtered,
        (offset = 0) => [{ offset, filter: props.filter }, offset],
        (query, offset) =>
          (query as Record<string, Todo[]>)[
            verify(query, 'todos_1', ['FilteredQuery'], ['offset', 'offset', 'filter', 'filter'], {
              offset,
              filter: props.filter,
            })
          ],
        (page, offset) => ((page as Todo[]).length === 1 && offset === 0 ? 1 : undefined),
      );
      seen = feed;
      return h(
        'p',
        null,
        feed.pages
          .flat()
          .map((todo) => todo.text)
          .join(','),
      );
    }
    view.render(app(client, h(Feed, null)));
    await until(() => expect(view.text()).toBe('open1'));
    const more = seen!.loadMore();
    await until(() => expect(release).toBeDefined());
    // The second page was sent with done = false; the page callback now reads done = true.
    props.filter.done = true;
    release!();
    // Settles, not stays pending: looked for by lookUntil's rule (500 ms and 100 looks), not one race against a 500 ms timer.
    let state = 'pending';
    void more.then(() => (state = 'settled'));
    expect(
      await lookUntil(
        () => state,
        (now) => now === 'settled',
        { timeout: 500, every: 5 },
      ),
    ).toBe('settled');
    await until(() =>
      expect(view.text()).toMatch(
        /^error: tactiql: "todos_1" is read from the data of FilteredQuery with filter = \{"done":true\}, but FilteredQuery was started with \$filter = \{"done":false\}/,
      ),
    );
  });
}
