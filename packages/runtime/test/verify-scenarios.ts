/**
 * The development check of hoisted arguments, as compiled code of a development build
 * runs it: a field read with hoisted arguments reads its key through
 * `verifyArguments`, which compares the values the source computes at the read with
 * the variables the operation was started with. The same scenarios run in React and
 * Preact (`react-pages.test.ts`, `preact-pages.test.ts`).
 */
import { Client, fetchExchange } from '@urql/core';
import { afterEach, expect, it } from 'vitest';
import { setRuntimeGuard } from '../src/guard.ts';
import type { OperationArtifact, Pages } from '../src/index.ts';
import type { NextCallback, PageCallback, PageVariables } from '../src/pages.ts';
import { createServer, until, type Bindings, type View } from './scenarios.ts';

type Verify = (receiver: unknown, key: string, roots: readonly string[], paths: readonly string[], args: unknown) => string;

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
  document: 'query GuardedQuery($show: Boolean!) { todos_75e19de9: todos(limit: 1) @include(if: $show) { __typename id text } }',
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
  const startQuery = bindings.startQuery as (artifact: OperationArtifact, variables?: object, options?: object) => Record<string, unknown>;
  const startPages = bindings.startPages as <T>(artifact: OperationArtifact, variables: PageVariables, page: PageCallback, next: NextCallback) => Pages<T>;
  const verify = bindings.verifyArguments as Verify;

  const app = (client: Client, child: unknown) =>
    h(bindings.Provider, { value: client }, h(Boundary, null, h(Suspense, { fallback: h('p', null, 'Loading') }, child)));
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
    const todos = query[verify(query, 'todos_10fafee0', ['TodosQuery'], ['limit', 'limit'], { limit: props.settings.limit })] as Todo[];
    return h('p', null, todos.map((todo) => todo.text).join(','));
  }

  it('throws where a hoisted argument changed after the query started, naming both values', async () => {
    start(h(Changing, { settings: { limit: 2 }, change: (settings: { limit: number }) => void settings.limit++ }));
    await until(() =>
      expect(view.text()).toMatch(
        /^error: nogql: "todos" is read from the data of TodosQuery with limit = \d+, but TodosQuery was started with \$limit = \d+ for it: the value changed after that/,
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
      const todos = query[verify(query, 'todos_10fafee0', ['TodosQuery'], ['limit', 'limit'], { limit: props.limit })] as Todo[];
      return h('p', null, todos.map((todo) => todo.text).join(','));
    }
    const server = createServer();
    const client = server.client();
    view.render(app(client, h(Kept, { limit: 2 })));
    await until(() => expect(view.text()).toBe('t1,t2'));
    server.delay = () => 30;
    // The limit is 3 now, and the data on screen was fetched with 2: no error.
    view.render(app(client, h(Kept, { limit: 3 })));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(view.text()).toBe('t1,t2');
    await until(() => expect(view.text()).toBe('t1,t2,t3'));
  });

  it('says that a condition changed when a field selected under it is missing', async () => {
    // Each render changes its own copy: React renders again once before giving up.
    function Guarded(props: { show: boolean }) {
      const settings = { show: props.show };
      const query = startQuery(guardedQuery, { show: settings.show });
      settings.show = true;
      return h('p', null, settings.show ? (query.todos_75e19de9 as Todo[]).map((todo) => todo.text).join(',') : 'hidden');
    }
    start(h(Guarded, { show: false }));
    await until(() =>
      expect(view.text()).toMatch(/^error: nogql: "todos_75e19de9" was read from the data of GuardedQuery.*only under a condition, and GuardedQuery was started with \$show = false/),
    );
  });

  it('compares each page with the variables it was loaded with', async () => {
    function Feed(props: { prefix?: string }) {
      const feed = startPages<Connection>(
        feedQuery,
        (after = null) => [{ first: 2, after, prefix: props.prefix }, after],
        (query, after) =>
          (query as Record<string, Connection>)[
            verify(query, 'todoPages_0c2d9e1a', ['FeedQuery'], ['first', 'first', 'after', 'after', 'prefix', 'prefix'], { first: 2, after, prefix: props.prefix })
          ],
        (page) => ((page as Connection).pageInfo.hasNextPage ? (page as Connection).pageInfo.endCursor : undefined),
      );
      seen = feed as Pages<unknown>;
      return h('p', null, feed.pages.flatMap((page) => page.edges).map((edge) => edge.node.text).join(','));
    }
    let seen: Pages<unknown> | undefined;
    start(h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2'));
    await seen!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4'));
  });

  it('compares a page with the variables it was sent with when an object argument changes in place while it loads', async () => {
    /** `startPages((query, offset = 0) => query.todos({ limit: 1, offset, filter: props.filter }), ...)`, compiled. */
    const filtered: OperationArtifact = {
      kind: 'query',
      name: 'FilteredQuery',
      id: 'filtered',
      document: 'query FilteredQuery($offset: Int, $filter: TodoFilter) { todos_1: todos(limit: 1, offset: $offset, filter: $filter) { __typename id text } }',
      typenames: ['Todo'],
    };
    let release: (() => void) | undefined;
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [fetchExchange],
      preferGetMethod: false,
      fetch: async (_url, init) => {
        const { variables } = JSON.parse(String(init?.body)) as { variables: { offset: number; filter: { done: boolean } } };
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
          (query as Record<string, Todo[]>)[verify(query, 'todos_1', ['FilteredQuery'], ['offset', 'offset', 'filter', 'filter'], { offset, filter: props.filter })],
        (page, offset) => ((page as Todo[]).length === 1 && offset === 0 ? 1 : undefined),
      );
      seen = feed;
      return h('p', null, feed.pages.flat().map((todo) => todo.text).join(','));
    }
    view.render(app(client, h(Feed, null)));
    await until(() => expect(view.text()).toBe('open1'));
    const more = seen!.loadMore();
    await until(() => expect(release).toBeDefined());
    // The second page was sent with done = false; the page callback now reads done = true.
    props.filter.done = true;
    release!();
    expect(await Promise.race([more.then(() => 'settled'), new Promise((resolve) => setTimeout(resolve, 500, 'pending'))])).toBe('settled');
    await until(() =>
      expect(view.text()).toMatch(/^error: nogql: "todos_1" is read from the data of FilteredQuery with filter = \{"done":true\}, but FilteredQuery was started with \$filter = \{"done":false\}/),
    );
  });
}
