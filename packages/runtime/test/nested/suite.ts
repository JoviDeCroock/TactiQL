/**
 * Feeds whose first page comes with their parent (`startPages(issue, (issue, after = null) =>
 * issue.comments({ first: 2, after }), next)`): page one is part of the parent's query, later pages are
 * read through `node(id:)`. Run in React and Preact (`react-pages.test.ts`, `preact-pages.test.ts`),
 * forward and as `{ previous }` feeds: the set-up every part shares (the components on screen, what they
 * handed out, the helpers for the direction), and the parts by subject, called in the order they were
 * written. The parts of one pass over the two caches run inside that pass.
 */
import { Client, cacheExchange } from '@urql/core';
import { afterEach, expect, it as vitestIt } from 'vitest';
import { holdFailures } from '../../src/bindings.ts';
import { normalizedCache as graphcache } from '../../src/graphcache.ts';
import type { OperationArtifact, Pages } from '../../src/index.ts';
import { mirroredBindings } from '../mirror.ts';
import type { Bindings, View } from '../scenarios.ts';
import { calledFor } from './called-for.ts';
import { derivedFeeds } from './derived-feeds.ts';
import { listsAndReaders } from './lists-and-readers.ts';
import { parentRefreshes } from './parent-refreshes.ts';
import {
  type Comment,
  type Connection,
  issueQuery,
  listPages,
  listParent,
  mirrorNested,
  pagesQuery,
} from './server.ts';

/**
 * The nested feeds' scenarios; `previous` runs them again as `{ previous }` feeds over the
 * mirrored list, case for case (see mirror.ts): an insert at a feed's start goes at the
 * mirrored list's end.
 */
export function nestedScenarios(view: View, forward: Bindings, direction: 'next' | 'previous' = 'next'): void {
  const suite = createNestedSuite(view, forward, direction);
  for (const [cacheName, exchange] of suite.caches) {
    listsAndReaders(suite, cacheName, exchange);
    calledFor(suite, cacheName, exchange);
    parentRefreshes(suite, cacheName, exchange);
  }
  derivedFeeds(suite);
}

/** The components, what they handed out and the helpers the parts share, with the hook that unmounts the view after each test. */
function createNestedSuite(view: View, forward: Bindings, direction: 'next' | 'previous' = 'next') {
  const bindings = direction === 'previous' ? mirroredBindings(forward, mirrorNested) : forward;
  const mirrored = direction === 'previous';
  /** An operation a test runs itself (`connect(client)`, `client.query`): the mirrored list's for a `{ previous }` feed. */
  const asked = (artifact: OperationArtifact) => (mirrored ? mirrorNested(artifact) : artifact);
  /** The request log's reason for a page `loadMore()` (`loadPrevious()`) asked for. */
  const pageReason = mirrored ? '(page: previous)' : '(page)';
  /** A path in a page's data as errors name it (field names): the mirrored list's are `history` and `tail`, its items in list order. */
  const pathOf = (path: readonly (string | number)[], items = 2) =>
    mirrored
      ? path.map((step, index) =>
          step === 'comments'
            ? 'history'
            : step === 'list'
              ? 'tail'
              : typeof step === 'number'
                ? path[index - 1] === 'list'
                  ? step
                  : items - 1 - step
                : step,
        )
      : path;
  const it = (
    direction === 'next'
      ? vitestIt
      : (name: string, fn: () => unknown, timeout?: number) =>
          vitestIt(`${name} (a { previous } feed)`, fn as () => Promise<void>, timeout)
  ) as typeof vitestIt;
  const { h, Suspense, Boundary } = view;
  const startQuery = bindings.startQuery as (
    artifact: OperationArtifact,
    variables?: object,
    options?: object,
  ) => { issue: Record<string, unknown> };
  const startPages = bindings.startPages as (...args: unknown[]) => Pages<unknown>;
  const startMutation = bindings.startMutation as () => (
    artifact: OperationArtifact,
    field: string,
    variables: object,
    options?: object,
  ) => Promise<unknown>;
  const { refetch } = bindings;

  let fallbacks = 0;
  const Fallback = () => {
    fallbacks++;
    return h('p', null, 'Loading');
  };
  const app = (client: Client, child: unknown) =>
    h(bindings.Provider, { value: client }, h(Boundary, null, h(Suspense, { fallback: h(Fallback, null) }, child)));

  const seen: { parent?: unknown; feed?: Pages<unknown>; renders: string[][]; stale?: boolean[] } = { renders: [] };

  /** The issue's comments as a feed whose first page came with the issue. */
  const commentsFeed = (issue: Record<string, unknown>, pages: OperationArtifact = pagesQuery, options?: object) =>
    startPages(
      pages,
      (after: string | null = null) => [{ after, id: issue.id }, after],
      issue,
      (source: Record<string, unknown>) => source.comments_k,
      (page: Connection) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
      options,
    ) as Pages<Connection>;

  function Comments({ issue, pages }: { issue: Record<string, unknown>; pages?: OperationArtifact }) {
    const feed = commentsFeed(issue, pages);
    seen.feed = feed;
    const ids = feed.pages.flatMap((page) => page.edges).map((edge) => edge.node.body);
    seen.renders.push(ids);
    return h(
      'p',
      null,
      `${ids.join(',')}${feed.hasMore ? ' +' : ''}${feed.loading ? ' …' : ''}${feed.error ? ' !' : ''}`,
    );
  }

  function Issue({ id, pages }: { id: string; pages?: OperationArtifact }) {
    const data = startQuery(issueQuery, { id });
    seen.parent = data;
    return h(Comments, { issue: data.issue, pages });
  }

  function List({ issue }: { issue: Record<string, unknown> }) {
    const feed = startPages(
      listPages,
      (offset = 0) => [{ offset, id: issue.id }, offset],
      issue,
      (source: Record<string, unknown>) => source.list_k,
      (page: Comment[], offset: number) => (page.length === 2 ? offset + 2 : undefined),
    );
    seen.feed = feed;
    const ids = (feed.pages as Comment[][]).flat().map((comment) => comment.body);
    seen.renders.push(ids);
    seen.stale?.push((bindings as Bindings & { isStale(target: unknown): boolean }).isStale(feed));
    return h('p', null, `${ids.join(',')}${feed.hasMore ? ' +' : ''}`);
  }

  function ListIssue({ id }: { id: string }) {
    const data = startQuery(listParent, { id });
    seen.parent = data;
    return h(List, { issue: data.issue });
  }

  afterEach(() => {
    view.unmount();
    holdFailures(1000);
  });

  const caches = [
    ['document cache', () => cacheExchange],
    ['Graphcache', () => graphcache()],
  ] as const;

  /** Every render showed a list without an item twice, which is a prefix of one of the lists given. */
  const consistentRenders = (...lists: string[][]) => {
    for (const ids of seen.renders) {
      expect(new Set(ids).size).toBe(ids.length);
      expect(lists.some((list) => ids.every((id, index) => list[index] === id))).toBe(true);
    }
  };
  const strictApp = (client: Client, child: unknown) =>
    view.StrictMode ? h(view.StrictMode, null, app(client, child)) : app(client, child);
  return {
    view,
    bindings,
    mirrored,
    asked,
    pageReason,
    pathOf,
    it,
    h,
    startQuery,
    startPages,
    startMutation,
    refetch,
    app,
    seen,
    commentsFeed,
    Comments,
    Issue,
    ListIssue,
    caches,
    consistentRenders,
    strictApp,
    get fallbacks() {
      return fallbacks;
    },
    set fallbacks(value) {
      fallbacks = value;
    },
  };
}

export type NestedSuite = ReturnType<typeof createNestedSuite>;
