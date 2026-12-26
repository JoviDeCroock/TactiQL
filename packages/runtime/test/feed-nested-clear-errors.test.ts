/**
 * A parent refetch that succeeds with unchanged data clears a direct nested feed's first-page errors,
 * a forward feed's and a `{ previous }` feed's.
 */
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';
import type { OperationArtifact } from '../src/index.ts';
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
  it.each([
    ['document cache', () => cacheExchange, 'next'],
    ['Graphcache', () => graphcache(), 'next'],
    ['document cache', () => cacheExchange, 'previous'],
    ['Graphcache', () => graphcache(), 'previous'],
  ] as const)(
    'clears a nested first-page error after the parent returns identical data without errors (%s, %s)',
    async (_name, cache, direction) => {
      const isReact = framework === 'React StrictMode';
      const bindings = isReact ? await import('../src/react.ts') : await import('../src/preact.ts');
      const h = (isReact ? react.createElement : preact.h) as (...args: any[]) => any;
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
        await until(() => expect(container.textContent).toBe('1/1'));
        failed = false;
        await bindings.refetch(rootQuery);
        await until(() => expect(container.textContent).toMatch(/^0\//));
        expect(container.textContent).toBe('0/0');
      } finally {
        if (root) root.unmount();
        else preact.render(null, container);
        container.remove();
      }
    },
  );
});
