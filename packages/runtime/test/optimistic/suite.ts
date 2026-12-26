/**
 * The optimistic-update scenarios, run in React and Preact (`react-optimistic.test.ts`,
 * `preact-optimistic.test.ts`): the set-up every part shares (the components on screen, what they
 * saw, `start` and the watchdog over the event loop), and the parts by subject, called in the order
 * they were written. The server, its schema and the artifacts are in `../optimistic.ts`.
 */
import { Client, cacheExchange } from '@urql/core';
import { normalizedCache as graphcache } from '../../src/graphcache.ts';
import type { OperationArtifact, Pages } from '../../src/index.ts';
import { overlayCount } from '../../src/optimistic.ts';
import type { NextCallback, PageCallback, PageVariables } from '../../src/pages.ts';
import {
  type Connection,
  createServer,
  feedQuery,
  guardEventLoop,
  type Mutate,
  mutation,
  query,
  setDoneMutation,
  show,
  type Todo,
  todoQuery,
  todosQuery,
  toggleMutation,
} from '../optimistic.ts';
import type { Bindings, View } from '../scenarios.ts';
import { askedAgain } from './asked-again.ts';
import { confirmedValues } from './confirmed.ts';
import { feedPages } from './feed-pages.ts';
import { inserts } from './inserts.ts';
import { lateLoads } from './late-loads.ts';
import { nullObjects } from './null-objects.ts';
import { overlappingEdits } from './overlapping.ts';
import { optimisticValues } from './values.ts';

/** `startQuery().todos({ limit })`. */
const firstQuery = query('FirstQuery', 'query FirstQuery($limit: Int) { todos(limit: $limit) { __typename id done } }');

/** These scenarios never reset an error boundary: a view without `reset` runs them. */
export function optimisticScenarios(view: Omit<View, 'reset'>, bindings: Bindings): void {
  const suite = createOptimisticSuite(view, bindings);
  lateLoads(suite);
  optimisticValues(suite);
  confirmedValues(suite);
  overlappingEdits(suite);
  feedPages(suite);
  nullObjects(suite);
  askedAgain(suite);
  inserts(suite);
}

/** The components, what they saw and the helpers the parts share, with the hooks that unmount the view and watch the event loop after each test. */
function createOptimisticSuite(view: Omit<View, 'reset'>, bindings: Bindings) {
  const { h, Suspense, Boundary } = view;
  const startQuery = bindings.startQuery as (
    artifact: OperationArtifact,
    variables?: object,
  ) => { todos: Todo[]; todo: Todo | null };
  const startPages = bindings.startPages as <T>(
    artifact: OperationArtifact,
    variables: PageVariables,
    page: PageCallback,
    next: NextCallback,
    options?: object,
  ) => Pages<T>;
  const startMutation = bindings.startMutation as () => Mutate;
  const { refetch } = bindings;

  const app = (client: Client, children: unknown[]) =>
    h(
      bindings.Provider,
      { value: client },
      h(Boundary, null, h(Suspense, { fallback: h('p', null, 'Loading') }, ...children)),
    );

  const seen = {
    query: undefined as unknown,
    texts: [] as string[],
    mutate: undefined as unknown as Mutate,
    renders: { one: 0 },
    first: [] as string[],
    feed: undefined as Pages<unknown> | undefined,
  };

  let run = 100;
  function Todos() {
    const data = startQuery(todosQuery, { limit: run });
    seen.query = data;
    const text = show(data.todos);
    seen.texts.push(text);
    return h('p', null, text);
  }

  function First() {
    const data = startQuery(firstQuery, { limit: 2 });
    const text = show(data.todos);
    seen.first.push(text);
    return h('p', null, `first ${text}`);
  }

  function One() {
    const data = startQuery(todoQuery, { id: 't2' });
    seen.renders.one++;
    return h('p', null, `one ${data.todo ? show([data.todo]) : ''}`);
  }

  function Feed() {
    const feed = startPages<Connection>(
      feedQuery,
      (after = null) => [{ first: 2, after }, after],
      (data) => (data as { todoPages: Connection }).todoPages,
      (page) => ((page as Connection).pageInfo.hasNextPage ? (page as Connection).pageInfo.endCursor : undefined),
    );
    seen.feed = feed as Pages<unknown>;
    const text = show(feed.pages.flatMap((page) => page.edges).map((edge) => edge.node));
    seen.texts.push(text);
    return h('p', null, text);
  }

  function Mutator() {
    seen.mutate = startMutation();
    return null;
  }

  guardEventLoop(view);

  const start = (client: Client, ...children: unknown[]) => {
    run++;
    seen.texts = [];
    seen.first = [];
    seen.renders.one = 0;
    view.render(app(client, children));
    return client;
  };

  const text = () => view.text();
  const toggle = (id: string, done: boolean) =>
    seen.mutate(toggleMutation, 'toggleTodo', { id }, { optimistic: { id, done } });
  /** Whether no overlay is left: every query hands out urql's own data again. */
  const plain = (client: Client) => overlayCount(client) === 0;
  const todosAfter = (server: ReturnType<typeof createServer>, answered: number) =>
    server.requests.filter((request) => request.operation === 'TodosQuery' && request.after >= answered);

  /** `startQuery(kept, { limit }, { keepPrevious: true })`: the previous limit's data stays, stale, while another loads. */
  const keptQuery = query('KeptQuery', 'query KeptQuery($limit: Int) { todos(limit: $limit) { __typename id done } }');
  function Kept({ limit }: { limit: number }) {
    const data = (
      bindings.startQuery as (artifact: OperationArtifact, variables: object, options: object) => { todos: Todo[] }
    )(keptQuery, { limit }, { keepPrevious: true });
    return h(
      'p',
      null,
      `${show(data.todos.slice(0, 2))}${(bindings.isStale as (target: unknown) => boolean)(data) ? ' stale' : ''}`,
    );
  }
  const caches = [
    ['document cache', () => cacheExchange],
    ['Graphcache', () => graphcache()],
  ] as const;
  /** The connection of todos, `first` a page. */
  const connectionFeed = (first: number, options?: object) =>
    startPages<Connection>(
      feedQuery,
      (after = null) => [{ first, after }, after],
      (data) => (data as { todoPages: Connection }).todoPages,
      (page) => ((page as Connection).pageInfo.hasNextPage ? (page as Connection).pageInfo.endCursor : null),
      options,
    );
  const strict = (tree: unknown) => (view.StrictMode ? h(view.StrictMode, null, tree) : tree);
  const addTodo: OperationArtifact = {
    ...mutation(
      'AddTodoMutation',
      'mutation AddTodoMutation($text: String!) { addTodo(text: $text) { __typename id done } }',
    ),
    entities: { Todo: { keys: ['id'], fields: ['done'] } },
  };
  const deleteTodo: OperationArtifact = {
    ...mutation('DeleteTodoMutation', 'mutation DeleteTodoMutation($id: ID!) { deleteTodo(id: $id) }'),
    typenames: [],
    entities: { Todo: { keys: ['id'], fields: [] } },
  };
  const setDone: OperationArtifact = { ...setDoneMutation, entities: { Todo: { keys: ['id'], fields: ['done'] } } };
  return {
    view,
    bindings,
    h,
    Suspense,
    startQuery,
    startPages,
    connectionFeed,
    startMutation,
    refetch,
    app,
    seen,
    Todos,
    First,
    One,
    Feed,
    Mutator,
    start,
    text,
    toggle,
    plain,
    todosAfter,
    Kept,
    caches,
    strict,
    addTodo,
    deleteTodo,
    setDone,
    get run() {
      return run;
    },
    set run(value) {
      run = value;
    },
  };
}

export type OptimisticSuite = ReturnType<typeof createOptimisticSuite>;
