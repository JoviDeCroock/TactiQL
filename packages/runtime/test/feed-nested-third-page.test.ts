/**
 * A nested feed's parent refreshes while its old third page is held: the new cursors are requested, all six rows show in order, and the late page is ignored.
 * The same for a `{ previous }` feed over the mirrored list.
 */
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { OperationArtifact, Pages, PreviousPages } from '../src/index.ts';
import { until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
const react = await import('react');
const reactDOM = await import('react-dom/client');
const preact = await import('preact');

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

describe.each(['React StrictMode', 'Preact'] as const)('%s', (framework) => {
  // Each twice: a forward feed, and its `{ previous }` twin over the mirrored list (each page's
  // rows the other way round, the pages read toward the list's start), read back the forward way.
  it.each([
    ['document cache', () => cacheExchange, 'next'],
    ['Graphcache', () => graphcache(), 'next'],
    ['document cache', () => cacheExchange, 'previous'],
    ['Graphcache', () => graphcache(), 'previous'],
  ] as const)(
    'keeps a nested feed consistent when its parent refreshes during page three (%s, %s)',
    async (_name, cache, direction) => {
      const mirrored = direction === 'previous';
      const isReact = framework === 'React StrictMode';
      const bindings = isReact ? await import('../src/react.ts') : await import('../src/preact.ts');
      const h = (isReact ? react.createElement : preact.h) as (...args: any[]) => any;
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

      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = isReact ? reactDOM.createRoot(container) : undefined;
      const tree = h(
        bindings.Provider,
        { value: client },
        h(bindings.QueryBoundary, { pending: 'loading', fallback: (error: Error) => error.message }, h(Screen)),
      );
      try {
        if (root) root.render(h(react.StrictMode, null, tree));
        else preact.render(tree, container);
        await until(() => expect(container.textContent).toBe('1,2'));
        await loadMore();
        await until(() => expect(container.textContent).toBe('1,2,3,4'));
        const more = loadMore();
        await until(() => expect(requested.at(-1)?.after).toBe('4'));
        list = ['0', ...list];
        suffix = '!';
        const refreshed = bindings.refetch(rootQuery);
        await refreshed;
        await more;
        await until(() => expect(container.textContent).toBe('0!,1!,2!,3!,4!,5!'));
        release();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(container.textContent).toBe('0!,1!,2!,3!,4!,5!');
        expect([...new Set(seen.map((text) => text.replaceAll('!', '')))]).toEqual(['1,2', '1,2,3,4', '0,1,2,3,4,5']);
        expect(requested.map(({ after }) => after)).toEqual([null, '2', '4', null, '1', '3']);
      } finally {
        if (root) root.unmount();
        else preact.render(null, container);
        container.remove();
        release();
      }
    },
    compileLimit(1),
  );
});
