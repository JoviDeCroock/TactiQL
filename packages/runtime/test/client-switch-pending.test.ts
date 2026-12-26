/**
 * Two Providers request the same feed; one switches client while an old page and an optimistic mutation are pending: both show the new client's data, the old client sends nothing more and its overlay goes.
 * Twice: a forward feed (`loadMore()`), and a `{ previous }` feed (`loadPrevious()`), one row a page, so the screens are the same.
 */
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';
import type { OperationArtifact, Pages } from '../src/index.ts';
import { overlayCount } from '../src/optimistic.ts';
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

const artifact: OperationArtifact = {
  kind: 'query',
  name: 'PendingClientFeedQuery',
  id: 'pending-client-feed',
  document: 'query PendingClientFeedQuery($offset: Int!) { todos(offset: $offset) { __typename id text } }',
  typenames: ['Todo'],
};

const edit: OperationArtifact = {
  kind: 'mutation',
  name: 'PendingClientEditMutation',
  id: 'pending-client-edit',
  document: 'mutation PendingClientEditMutation { editTodo { __typename id text } }',
  typenames: ['Todo'],
  entities: { Todo: { keys: ['id'], fields: ['text'] } },
  optimistic: { keys: { Todo: ['id'] } },
};

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

describe.each(['React StrictMode', 'Preact'] as const)('%s', (framework) => {
  describe.each(['next', 'previous'] as const)('%s', (direction) => {
    it.each([
      ['document cache', () => cacheExchange],
      ['Graphcache', () => graphcache()],
    ] as const)(
      'isolates same-key feeds and detaches the old one with a page and mutation pending (%s)',
      async (_name, cache) => {
        const isReact = framework === 'React StrictMode';
        const bindings = isReact ? await import('../src/react.ts') : await import('../src/preact.ts');
        const h = (isReact ? react.createElement : preact.h) as (...args: any[]) => any;
        const pageReply = gate();
        const mutationReply = gate();

        function makeClient(name: 'A' | 'B') {
          const requests: string[] = [];
          const todo = (offset: number, text: string) => ({ __typename: 'Todo', id: String(offset + 1), text });
          const client = new Client({
            url: 'http://localhost/graphql',
            preferGetMethod: false,
            exchanges: [cache(), fetchExchange],
            fetch: async (_url, init) => {
              const input = JSON.parse(String(init?.body)) as { operationName: string; variables: { offset: number } };
              if (input.operationName === edit.name) {
                requests.push('mutation');
                await mutationReply.wait;
                return Response.json({ data: { editTodo: todo(0, 'A saved') } });
              }
              const offset = input.variables.offset;
              requests.push(String(offset));
              if (name === 'A' && offset === 1) await pageReply.wait;
              return Response.json({ data: { todos: [todo(offset, `${name}${offset}`)] } });
            },
          });
          return { client, requests };
        }

        type Row = { text: string };
        type Mutate = (
          operation: OperationArtifact,
          field: string,
          variables: object,
          options: object,
        ) => Promise<unknown>;
        const a = makeClient('A');
        const b = makeClient('B');
        let left: { feed: { pages: readonly unknown[]; loadMore: () => Promise<void> }; mutate: Mutate } | undefined;
        function List({ side }: { side: string }) {
          const mutate = bindings.startMutation() as unknown as Mutate;
          const next = (_page: unknown, offset: unknown) => (offset === 0 ? 1 : null);
          const started = bindings.startPages(
            artifact,
            (offset = 0) => [{ offset }, offset],
            (data: unknown) => (data as { todos: Row[] }).todos,
            direction === 'previous' ? { previous: next } : next,
          ) as Pages<unknown> & { loadPrevious?: () => Promise<void> };
          const feed = { pages: started.pages, loadMore: started.loadPrevious ?? started.loadMore };
          if (side === 'left') left = { feed, mutate };
          return h(
            'p',
            { 'data-side': side },
            (feed.pages as Row[][])
              .flat()
              .map((row) => row.text)
              .join(','),
          );
        }

        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = isReact ? reactDOM.createRoot(container) : undefined;
        function render(leftClient: Client) {
          const provider = (side: string, client: Client) =>
            h(
              bindings.Provider,
              { key: side, value: client },
              h(bindings.QueryBoundary, { pending: 'loading', fallback: 'failed' }, h(List, { side })),
            );
          const tree = h('main', null, provider('left', leftClient), provider('right', b.client));
          if (root) root.render(h(react.StrictMode, null, tree));
          else preact.render(tree, container);
        }
        const screen = () => [...container.querySelectorAll('p')].map((p) => p.textContent);
        let more: Promise<void> | undefined;
        let mutation: Promise<unknown> | undefined;
        try {
          render(a.client);
          await until(() => expect(screen()).toEqual(['A0', 'B0']));
          more = left!.feed.loadMore();
          await until(() => expect(a.requests).toEqual(['0', '1']));
          mutation = left!.mutate(edit, 'editTodo', {}, { optimistic: { id: '1', text: 'A optimistic' } });
          await until(() => expect(screen()).toEqual(['A optimistic', 'B0']));
          render(b.client);
          await until(() => expect(screen()).toEqual(['B0', 'B0']));
          await more;
          mutationReply.release();
          pageReply.release();
          await mutation;
          await until(() => expect(overlayCount(a.client)).toBe(0));
          expect(screen()).toEqual(['B0', 'B0']);
          expect(a.requests).toEqual(['0', '1', 'mutation']);
          expect(b.requests).toEqual(['0']);
        } finally {
          if (root) root.unmount();
          else preact.render(null, container);
          container.remove();
          mutationReply.release();
          pageReply.release();
          await Promise.all([more, mutation]);
        }
      },
    );
  });
});
