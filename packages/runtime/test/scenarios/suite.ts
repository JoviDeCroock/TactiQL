/**
 * The scenarios of queries and feeds, run in React and Preact (`react-pages.test.ts`,
 * `preact-pages.test.ts`), forward and as `{ previous }` feeds: the set-up every part shares (`it` and
 * `describe` for the way feeds are started, the components on screen, what they handed out, `start`),
 * and the parts by subject, called in the order they were written. The server, the artifacts and the
 * helpers other tests use too are in `../scenarios.ts`.
 */
import { Client } from '@urql/core';
import { afterEach, describe as vitestDescribe, it as vitestIt } from 'vitest';
import { holdFailures } from '../../src/bindings.ts';
import type { OperationArtifact, Pages, PreviousPages } from '../../src/index.ts';
import type { NextCallback, PageCallback, PageVariables } from '../../src/pages.ts';
import { forwardView, unmirrored } from '../mirror.ts';
import {
  artifact,
  type Bindings,
  createServer,
  feedQuery,
  listQuery,
  mirror,
  removeMutation,
  type Todo,
  todosQuery,
  type View,
} from '../scenarios.ts';
import { feedLifecycle } from './feed-lifecycle.ts';
import { feeds } from './feeds.ts';
import { firstLoads } from './first-loads.ts';
import { overlappingLoads } from './overlapping-loads.ts';
import { partialCache } from './partial-cache.ts';
import { partialData } from './partial-data.ts';
import { polling } from './polling.ts';
import { queries } from './queries.ts';

/** What a feed test's body names: a feed component of the scenarios, or `startPages` itself. */
const FEED_TEST = /\b(?:Feed|List|PricedList|startPages)\b/;

/** `startQuery().todos({ limit })` reading `text` and `price({ currency: 'EUR' })`: a query a warm cache has only in part. */
const pricesQuery = artifact(
  'PricesQuery',
  'query PricesQuery($limit: Int) { todos(limit: $limit) { __typename id text price(currency: "EUR") } }',
);

const renameMutation: OperationArtifact = {
  kind: 'mutation',
  name: 'RenameMutation',
  id: 'rename',
  document:
    'mutation RenameMutation($id: ID!, $text: String!) { renameTodo(id: $id, text: $text) { __typename id text } }',
};

interface Connection {
  edges: { cursor: string; node: Todo }[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

/**
 * The scenarios, with the feeds started as compiled code starts them: `calls` passes the
 * operation and the two functions to `startPages()`; `previous` runs only the tests of feeds,
 * as `{ previous }` feeds over the mirrored list (see `mirror`), case for case: what each
 * shows, read through `forwardView`, is what the forward feed shows. A feed definition
 * (`startPages(definition, arg)`) hands the same functions on to the same feed: the
 * compiled definitions of feed-definitions.test.ts and later-mount.ts run that way.
 */
export function scenarios(view: View, bindings: Bindings, through: 'calls' | 'previous' = 'calls'): void {
  const suite = createScenariosSuite(view, bindings, through);
  partialCache(suite);
  queries(suite);
  feeds(suite);
  partialData(suite);
  overlappingLoads(suite);
  polling(suite);
  feedLifecycle(suite);
  firstLoads(suite);
}

/** The components, what they handed out and the helpers the parts share, with the hook that unmounts the view after each test. */
function createScenariosSuite(view: View, bindings: Bindings, through: 'calls' | 'previous' = 'calls') {
  const { h, Suspense, Boundary } = view;
  const it = (
    through === 'calls'
      ? vitestIt
      : (name: string, fn: () => unknown, timeout?: number) => {
          if (FEED_TEST.test(String(fn))) vitestIt(`${name} (a { previous } feed)`, fn as () => Promise<void>, timeout);
        }
  ) as typeof vitestIt;
  const describe = (
    through === 'calls'
      ? vitestDescribe
      : (name: string, fn: () => void) => {
          if (FEED_TEST.test(String(fn))) vitestDescribe(name, fn);
        }
  ) as typeof vitestDescribe;
  const startQuery = bindings.startQuery as (
    artifact: OperationArtifact,
    variables?: object,
    options?: object,
  ) => { todos: Todo[] };
  const call = bindings.startPages as <T>(...args: unknown[]) => Pages<T>;
  /** `startPages(artifact, variables, page, next, options)`, or the same feed as a `{ previous }` one over the mirrored list. */
  const startPages = <T>(
    artifact: OperationArtifact,
    variables: PageVariables,
    page: PageCallback,
    next: NextCallback,
    options?: object,
  ): Pages<T> => {
    if (through === 'calls') return call<T>(artifact, variables, page, next, options);
    return forwardView(
      call(mirror(artifact), variables, page, { previous: next }, options) as unknown as PreviousPages<T>,
    );
  };
  const errorsOf = (target: unknown) =>
    (bindings.errorsOf as (target: unknown) => readonly { message: string; path?: readonly (string | number)[] }[])(
      unmirrored(target),
    );
  const isStale = (target: unknown) => (bindings.isStale as (target: unknown) => boolean)(unmirrored(target));
  const startMutation = bindings.startMutation as () => (
    artifact: OperationArtifact,
    field: string,
    variables: object,
  ) => Promise<unknown>;
  const refetch: Bindings['refetch'] = (target, options) => bindings.refetch(unmirrored(target), options);
  /** The schema field the connection feed reads: the mirrored list's for a `{ previous }` feed (an app's Graphcache updater names it). */
  const pagesField = through === 'previous' ? 'todoHistory' : 'todoPages';
  /**
   * Where the first todo's text is in a connection page's data, as an error names it: a
   * `{ previous }` feed's page is in list order, the mirrored list's, so it is the page's last edge.
   */
  const firstText = through === 'previous' ? 'todoHistory.edges.1.node.text' : 'todoPages.edges.0.node.text';

  /** Counts fallbacks shown: a refetch or a later page must not show one. */
  let fallbacks = 0;
  const Fallback = () => {
    fallbacks++;
    return h('p', null, 'Loading');
  };
  const app = (client: Client, child: unknown) =>
    h(bindings.Provider, { value: client }, h(Boundary, null, h(Suspense, { fallback: h(Fallback, null) }, child)));

  /** What the latest render of a component handed out, for the test to act on as an event handler would. */
  const seen: {
    query?: unknown;
    feed?: Pages<unknown>;
    renders: string[][];
    remove?: (id: string) => Promise<unknown>;
    rename?: (id: string, text: string) => Promise<unknown>;
  } = { renders: [] };

  function Todos(props: { limit: number; policy?: string; partial?: boolean }) {
    const query = startQuery(
      todosQuery,
      { limit: props.limit },
      props.policy || props.partial ? { requestPolicy: props.policy, partial: props.partial } : undefined,
    );
    seen.query = query;
    return h('p', null, query.todos.map((todo) => todo.text).join(','));
  }

  function Feed(props: { prefix?: string; policy?: string; partial?: boolean }) {
    const feed = startPages<Connection>(
      feedQuery,
      (after = null) => [{ first: 2, after, prefix: props.prefix }, after],
      (query, _after) => (query as { todoPages: Connection }).todoPages,
      (page) => ((page as Connection).pageInfo.hasNextPage ? (page as Connection).pageInfo.endCursor : undefined),
      props.policy || props.partial ? { requestPolicy: props.policy, partial: props.partial } : undefined,
    );
    seen.feed = feed as Pages<unknown>;
    const ids = feed.pages.flatMap((page) => page.edges).map((edge) => edge.node.text);
    seen.renders.push(ids);
    return h(
      'p',
      null,
      `${ids.join(',')}${feed.hasMore ? ' +' : ''}${feed.loading ? ' …' : ''}${feed.error ? ' !' : ''}`,
    );
  }

  function Mutator() {
    const mutation = startMutation();
    seen.remove = (id) => mutation(removeMutation, 'removeTodo', { id });
    seen.rename = (id, text) => mutation(renameMutation, 'renameTodo', { id, text });
    return null;
  }

  function List() {
    const feed = startPages<Todo[]>(
      listQuery,
      (offset = 0) => [{ offset, limit: 2 }, offset],
      (query, _offset) => (query as { todoList: Todo[] }).todoList,
      (page, offset) => ((page as Todo[]).length === 2 ? (offset as number) + 2 : undefined),
    );
    seen.feed = feed as Pages<unknown>;
    const ids = feed.pages.flat().map((todo) => todo.text);
    seen.renders.push(ids);
    return h('p', null, `${ids.join(',')}${feed.hasMore ? ' +' : ''}`);
  }

  afterEach(() => {
    view.unmount();
    holdFailures(1000);
  });

  const start = (server: ReturnType<typeof createServer>, child: unknown) => {
    const client = server.client();
    seen.renders = [];
    view.render(app(client, child));
    return client;
  };

  function Prices(props: { limit: number; partial?: boolean; policy?: string }) {
    const query = startQuery(
      pricesQuery,
      { limit: props.limit },
      props.partial || props.policy ? { partial: props.partial, requestPolicy: props.policy } : undefined,
    ) as unknown as { todos: (Todo & { price: string | null })[] };
    seen.query = query;
    const text = query.todos.map((todo) => `${todo.text}=${todo.price ?? '-'}`).join(',');
    seen.renders.push([text]);
    return h('p', null, text);
  }
  const boundary = (key: string, child: unknown) => h(Suspense, { key, fallback: h(Fallback, null) }, child);
  return {
    view,
    bindings,
    through,
    h,
    Suspense,
    Boundary,
    it,
    describe,
    startQuery,
    startPages,
    errorsOf,
    isStale,
    startMutation,
    refetch,
    pagesField,
    firstText,
    app,
    seen,
    Todos,
    Feed,
    List,
    Mutator,
    start,
    Prices,
    boundary,
    get fallbacks() {
      return fallbacks;
    },
    set fallbacks(value) {
      fallbacks = value;
    },
  };
}

export type ScenariosSuite = ReturnType<typeof createScenariosSuite>;
