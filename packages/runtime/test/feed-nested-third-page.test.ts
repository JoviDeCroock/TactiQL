/**
 * A nested feed's parent refreshes while its old third page is held: the new cursors are requested, all six rows show in order, and the late page is ignored.
 * The same for a `{ previous }` feed over the mirrored list.
 */
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { OperationArtifact, Pages, PreviousPages } from '../src/index.ts';
import { until } from './scenarios.ts';
import { frameworks, mount, sleep } from './framework-views.ts';

const fields = '{ rows { __typename id text } next }';
const parent: OperationArtifact = {
  kind: 'query',
  name: 'ThirdPageParentQuery',
  id: 'third-page-parent',
  document: `query ThirdPageParentQuery { issue { __typename id comments(after: null) ${fields} } }`,
  typenames: ['Issue', 'Comment'],
};
const pages: OperationArtifact = {
  kind: 'query',
  name: 'ThirdPageFeedQuery',
  id: 'third-page-feed',
  document: `query ThirdPageFeedQuery($after: String) { issue { __typename id comments(after: $after) ${fields} } }`,
  typenames: ['Issue', 'Comment'],
  keys: { Comment: ['id'] },
  feed: { path: ['issue'], keys: ['id'], type: 'Issue', via: 'refetchFrom' },
};

describe.each(frameworks)('%s', (framework) => {
  // Each twice: a forward feed, and its `{ previous }` twin over the mirrored list (each page's
  // rows the other way round, the pages read toward the list's start), read back the forward way.
  const rows = [
    ['document cache', () => cacheExchange, 'next'],
    ['Graphcache', () => graphcache(), 'next'],
    ['document cache', () => cacheExchange, 'previous'],
    ['Graphcache', () => graphcache(), 'previous'],
  ] as const;

  it.each(rows)(
    'keeps a nested feed consistent when its parent refreshes during page three (%s, %s)',
    async (_name, cache, direction) => {
      const mirrored = direction === 'previous';
      const { bindings, h, StrictMode, app, commit, text: shown, unmount } = mount(framework);
      const requested: { operation: string; after: string | null }[] = [];
      let list = ['1', '2', '3', '4', '5', '6', '7'];
      let suffix = '';
      let release!: () => void;
      const delayed = new Promise<void>((resolve) => {
        release = resolve;
      });
      const client = new Client({
        url: 'http://localhost/graphql',
        preferGetMethod: false,
        exchanges: [cache(), fetchExchange],
        fetch: async (_url, init) => {
          const input = JSON.parse(String(init?.body)) as { operationName: string; variables?: { after?: string } };
          const after = input.variables?.after ?? null;
          requested.push({ operation: input.operationName, after });
          const start = after !== null ? list.indexOf(after) + 1 : 0;
          const forward = list.slice(start, start + 2).map((id) => ({ __typename: 'Comment', id, text: id + suffix }));
          // The mirrored list: the same page, in its order.
          const rows = mirrored ? [...forward].reverse() : forward;
          const response = {
            data: {
              issue: {
                __typename: 'Issue',
                id: 'issue-1',
                comments: {
                  __typename: 'Comments',
                  rows,
                  next: start + 2 < list.length ? forward.at(-1)!.id : null,
                },
              },
            },
          };
          if (after === '4' && !suffix) await delayed;
          return Response.json(response);
        },
      });

      type Page = { rows: { text: string }[]; next: string | null };
      type Issue = { comments: Page };
      let feed: Pages<unknown> | PreviousPages<unknown>;
      const loadMore = () =>
        mirrored ? (feed as PreviousPages<unknown>).loadPrevious() : (feed as Pages<unknown>).loadMore();
      let rootQuery: unknown;
      const seen: string[] = [];
      function Feed({ issue }: { issue: Issue }) {
        feed = bindings.startPages(
          pages,
          (after: unknown = null) => [{ after }, after],
          issue,
          (source: Issue) => source.comments,
          mirrored ? { previous: (page: Page) => page.next } : (page: Page) => page.next,
        ) as typeof feed;
        // Read the forward way: a `{ previous }` feed's pages in list order, each page's rows the mirrored list's.
        const shown = mirrored
          ? [...(feed.pages as Page[])].reverse().map((page) => [...page.rows].reverse())
          : (feed.pages as Page[]).map((page) => page.rows);
        const text = shown
          .flat()
          .map((row) => row.text)
          .join(',');
        seen.push(text);
        return h('p', null, text);
      }
      function Screen() {
        const data = bindings.startQuery(parent) as { issue: Issue };
        rootQuery = data;
        return h(Feed, { issue: data.issue });
      }

      try {
        commit(h(StrictMode, null, app(client, h(Screen))));
        await until(() => expect(shown()).toBe('1,2'));
        await loadMore();
        await until(() => expect(shown()).toBe('1,2,3,4'));
        const more = loadMore();
        await until(() => expect(requested.at(-1)?.after).toBe('4'));
        list = ['0', ...list];
        suffix = '!';
        const refreshed = bindings.refetch(rootQuery);
        await refreshed;
        await more;
        await until(() => expect(shown()).toBe('0!,1!,2!,3!,4!,5!'));
        release();
        await sleep(20);
        expect(shown()).toBe('0!,1!,2!,3!,4!,5!');
        expect([...new Set(seen.map((text) => text.replaceAll('!', '')))]).toEqual(['1,2', '1,2,3,4', '0,1,2,3,4,5']);
        expect(requested.map(({ after }) => after)).toEqual([null, '2', '4', null, '1', '3']);
      } finally {
        unmount();
        release();
      }
    },
    compileLimit(1),
  );

  // A parent refetch that succeeds with unchanged data clears a direct nested feed's first-page errors.
  it.each(rows)(
    'clears a nested first-page error after the parent returns identical data without errors (%s, %s)',
    async (_name, cache, direction) => {
      const { bindings, h, StrictMode, app, commit, text: shown, unmount } = mount(framework);
      const data = {
        issue: {
          __typename: 'Issue',
          id: 'issue-1',
          comments: {
            __typename: 'Comments',
            rows: [{ __typename: 'Comment', id: '1', text: null }],
            next: null,
          },
        },
      };
      let failed = true;
      const client = new Client({
        url: 'http://localhost/graphql',
        exchanges: [cache(), fetchExchange],
        fetch: async () =>
          Response.json({
            data,
            ...(failed
              ? { errors: [{ message: 'comment text failed', path: ['issue', 'comments', 'rows', 0, 'text'] }] }
              : {}),
          }),
      });

      type Issue = { comments: { rows: { text: string | null }[] } };
      let rootQuery: unknown;
      function Screen() {
        const result = bindings.startQuery(parent, {}, { partial: true }) as { issue: Issue };
        rootQuery = result;
        const feed = bindings.startPages(
          pages,
          (after: unknown = null) => [{ after }, after],
          result.issue,
          (source: Issue) => source.comments,
          direction === 'previous' ? { previous: () => null } : () => null,
          { partial: true },
        );
        const parentErrors = bindings.errorsOf(result).length;
        const feedErrors = bindings.errorsOf(feed).length;
        return h('p', null, `${parentErrors}/${feedErrors}`);
      }

      try {
        commit(h(StrictMode, null, app(client, h(Screen))));
        await until(() => expect(shown()).toBe('1/1'));
        failed = false;
        await bindings.refetch(rootQuery);
        await until(() => expect(shown()).toMatch(/^0\//));
        expect(shown()).toBe('0/0');
      } finally {
        unmount();
      }
    },
  );
});
