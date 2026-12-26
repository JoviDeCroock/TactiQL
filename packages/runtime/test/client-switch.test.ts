/**
 * A mounted component rendered under another client (`<Provider value={b}>` after `a`: a
 * user logging out and in as someone else). Nothing of client `a` is shown after the
 * switch, and nothing is sent to it: not its data while `b` loads, not its data when `b`'s
 * first load fails, not its feed pages, its subscription events, its `keepPrevious` data
 * or its polling. React and Preact, urql's document cache and Graphcache.
 */
import { Window } from 'happy-dom';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { Client, cacheExchange, subscriptionExchange, type ExecutionResult } from '@urql/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { CompiledDefinition } from '../src/client.ts';
import type { OperationArtifact, Pages } from '../src/index.ts';
import { createServer, until } from './scenarios.ts';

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
const preactCompat = await import('preact/compat');

const todos: OperationArtifact = {
  kind: 'query',
  name: 'SwitchTodosQuery',
  id: 'switch-todos',
  document: 'query SwitchTodosQuery($limit: Int) { todos(limit: $limit) { __typename id text } }',
  typenames: ['Todo'],
};

const definition: CompiledDefinition = {
  arity: 1,
  artifact: todos,
  variables: (limit) => [{ limit }, limit],
  read: (data) => (data as { todos: { text: string }[] }).todos,
};

const feedQuery: OperationArtifact = {
  kind: 'query',
  name: 'SwitchFeedQuery',
  id: 'switch-feed',
  document: 'query SwitchFeedQuery($offset: Int!) { todoList(offset: $offset, limit: 1) { __typename id text } }',
  typenames: ['Todo'],
};

const tick: OperationArtifact = {
  kind: 'subscription',
  name: 'SwitchTickSubscription',
  id: 'switch-tick',
  document: 'subscription SwitchTickSubscription { tick }',
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const clear: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of clear.splice(0)) cleanup();
});

type Row = { text: string };

describe.each(['react', 'preact'] as const)('%s', (framework) => {
  const jsx = (framework === 'react' ? react.createElement : preact.h) as (...args: any[]) => any;
  const Suspense = framework === 'react' ? react.Suspense : preactCompat.Suspense;
  let id = framework === 'react' ? 2000 : 3000;

  async function mount() {
    const bindings = framework === 'react' ? await import('../src/react.ts') : await import('../src/preact.ts');
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = framework === 'react' ? reactDOM.createRoot(container) : undefined;
    const commit = (tree: any) => (root ? root.render(tree) : preact.render(tree, container));
    clear.push(() => {
      if (root) root.unmount();
      else preact.render(null, container);
      container.remove();
    });
    const render = (client: Client, component: any, props: Record<string, unknown> = {}) =>
      commit(
        jsx(
          bindings.Provider,
          { value: client },
          jsx(
            bindings.QueryBoundary,
            {
              pending: jsx('p', null, 'Loading'),
              fallback: (error: Error) => jsx('p', null, `Error: ${error.message}`),
            },
            jsx(Suspense, { fallback: jsx('p', null, 'Loading') }, jsx(component, props)),
          ),
        ),
      );
    return { bindings, render, text: () => container.textContent };
  }

  describe.each([
    ['document cache', (): true => true],
    ['Graphcache', () => graphcache()],
  ] as const)('%s', (_cache, cache) => {
    /** Two servers: `b`'s todos read `t1 (b)`, so what is on screen tells which client it came from. */
    function servers() {
      const a = createServer(3);
      const b = createServer(3);
      b.revise(' (b)');
      return { a, b, clientA: a.client(cache()), clientB: b.client(cache()) };
    }

    const rows = (list: Row[]) => list.map((row) => row.text).join(',');

    it.each([
      ['a plain query', false],
      ['a definition', true],
    ] as const)(
      "%s shows the new client's first-load failure, not the old client's data",
      async (_name, viaDefinition) => {
        const { bindings, render, text } = await mount();
        const { a, b, clientA, clientB } = servers();
        b.failIf = () => true;
        const limit = ++id;
        function List() {
          const list = viaDefinition
            ? (bindings.startQuery(definition, limit) as Row[])
            : (bindings.startQuery(todos, { limit }) as { todos: Row[] }).todos;
          return jsx('p', null, rows(list));
        }
        render(clientA, List);
        await until(() => expect(text()).toBe('t1,t2,t3'));
        render(clientB, List);
        await until(() => expect(text()).toMatch(/^Error: \w+ failed: The server is down$/));
        expect(a.requests).toHaveLength(1);
      },
    );

    it.each([
      ['a plain query', false],
      ['a definition', true],
    ] as const)(
      "%s waits for the new client's data instead of showing the old client's",
      async (_name, viaDefinition) => {
        const { bindings, render, text } = await mount();
        const { a, b, clientA, clientB } = servers();
        b.delay = () => 60;
        const limit = ++id;
        const seen: string[] = [];
        function List() {
          const list = viaDefinition
            ? (bindings.startQuery(definition, limit) as Row[])
            : (bindings.startQuery(todos, { limit }) as { todos: Row[] }).todos;
          seen.push(rows(list));
          return jsx('p', null, rows(list));
        }
        render(clientA, List);
        await until(() => expect(text()).toBe('t1,t2,t3'));
        seen.length = 0;
        render(clientB, List);
        await until(() => expect(text()).toBe('t1 (b),t2 (b),t3 (b)'));
        expect(seen.filter((shown) => !shown.includes('(b)'))).toEqual([]);
        expect(a.requests).toHaveLength(1);
        expect(b.requests).toHaveLength(1);
      },
    );

    it('keepPrevious keeps nothing of the old client', async () => {
      const { bindings, render, text } = await mount();
      const { a, b, clientA, clientB } = servers();
      b.delay = () => 60;
      const limit = ++id;
      const seen: string[] = [];
      function List() {
        const list = bindings.startQuery(definition, limit, { keepPrevious: true }) as Row[];
        seen.push(`${rows(list)}:${bindings.isStale(list)}`);
        return jsx('p', null, rows(list));
      }
      render(clientA, List);
      await until(() => expect(text()).toBe('t1,t2,t3'));
      seen.length = 0;
      render(clientB, List);
      await until(() => expect(text()).toBe('t1 (b),t2 (b),t3 (b)'));
      expect(seen.filter((shown) => !shown.includes('(b)'))).toEqual([]);
      expect(a.requests).toHaveLength(1);

      // And when the new client's first load fails, its boundary shows it.
      b.failIf = () => true;
      render(clientA, List);
      await until(() => expect(text()).toBe('t1,t2,t3'));
      const limitB = ++id;
      function Other() {
        const list = bindings.startQuery(definition, limitB, { keepPrevious: true }) as Row[];
        return jsx('p', null, rows(list));
      }
      render(clientA, Other);
      await until(() => expect(text()).toBe('t1,t2,t3'));
      render(clientB, Other);
      await until(() => expect(text()).toMatch(/^Error: \w+ failed: The server is down$/));
    });

    it('polling stops on the old client and runs on the new one', async () => {
      const { bindings, render, text } = await mount();
      const { a, b, clientA, clientB } = servers();
      const limit = ++id;
      function List() {
        const list = (bindings.startQuery(todos, { limit }, { pollInterval: 25 }) as { todos: Row[] }).todos;
        return jsx('p', null, rows(list));
      }
      render(clientA, List);
      await until(() => expect(text()).toBe('t1,t2,t3'));
      await until(() => expect(a.requests.length).toBeGreaterThan(1));
      render(clientB, List);
      await until(() => expect(text()).toBe('t1 (b),t2 (b),t3 (b)'));
      await sleep(30);
      const sentToA = a.requests.length;
      await until(() => expect(b.requests.length).toBeGreaterThan(2));
      expect(a.requests).toHaveLength(sentToA);
    });

    it('refetch of what the old client showed refreshes what the new client shows', async () => {
      const { bindings, render, text } = await mount();
      const { a, b, clientA, clientB } = servers();
      const limit = ++id;
      let shown: unknown;
      function List() {
        const list = bindings.startQuery(definition, limit) as Row[];
        shown ??= list;
        return jsx('p', null, rows(list));
      }
      render(clientA, List);
      await until(() => expect(text()).toBe('t1,t2,t3'));
      render(clientB, List);
      await until(() => expect(text()).toBe('t1 (b),t2 (b),t3 (b)'));
      b.revise(' (b!)');
      await bindings.refetch(shown);
      await until(() => expect(text()).toBe('t1 (b!),t2 (b!),t3 (b!)'));
      expect(a.requests).toHaveLength(1);
    });

    it.each([
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ])(
      'a feed with two pages loaded starts over on the new client (keepPrevious: %s, the new client fails: %s)',
      async (keepPrevious, fails) => {
        const { bindings, render, text } = await mount();
        const { a, b, clientA, clientB } = servers();
        b.failIf = () => fails;
        b.delay = () => 40;
        let feed: Pages<unknown> | undefined;
        const seen: string[] = [];
        function List() {
          feed = bindings.startPages(
            feedQuery,
            (offset = 0) => [{ offset }, offset],
            (query: unknown) => (query as { todoList: Row[] }).todoList,
            (_page: unknown, offset: unknown) => ((offset as number) < 2 ? (offset as number) + 1 : null),
            { keepPrevious },
          );
          const shown = rows((feed.pages as Row[][]).flat());
          seen.push(shown);
          return jsx('p', null, shown);
        }
        render(clientA, List);
        await until(() => expect(text()).toBe('t1'));
        await feed!.loadMore();
        await until(() => expect(text()).toBe('t1,t2'));
        const sentToA = a.requests.length;
        seen.length = 0;
        render(clientB, List);
        if (fails) {
          await until(() => expect(text()).toMatch(/^Error: \w+ failed: The server is down$/));
        } else {
          await until(() => expect(text()).toBe('t1 (b)'));
          await feed!.loadMore();
          await until(() => expect(text()).toBe('t1 (b),t2 (b)'));
        }
        expect(seen.filter((shown) => !shown.includes('(b)'))).toEqual([]);
        expect(a.requests).toHaveLength(sentToA);
      },
    );

    it("a subscription drops the old client's events and stream", async () => {
      const { bindings, render, text } = await mount();
      const streams = new Map<string, { next(result: ExecutionResult): void; closed: boolean }>();
      const subscribing = (name: string) =>
        new Client({
          url: `http://localhost/${name}`,
          exchanges: [
            cache() === true ? cacheExchange : graphcache(),
            subscriptionExchange({
              forwardSubscription: () => ({
                subscribe(sink) {
                  const stream = { next: (result: ExecutionResult) => sink.next(result), closed: false };
                  streams.set(name, stream);
                  return { unsubscribe: () => void (stream.closed = true) };
                },
              }),
            }),
          ],
        });
      const clientA = subscribing('a');
      const clientB = subscribing('b');
      function Ticks() {
        const subscribe = bindings.startSubscription() as (...args: unknown[]) => number | undefined;
        const value = subscribe(tick, 'tick');
        return jsx('p', null, value === undefined ? 'waiting' : String(value));
      }
      render(clientA, Ticks);
      await until(() => expect(streams.has('a')).toBe(true));
      streams.get('a')!.next({ data: { tick: 1 } });
      await until(() => expect(text()).toBe('1'));
      render(clientB, Ticks);
      await until(() => expect(text()).toBe('waiting'));
      await until(() => expect(streams.has('b')).toBe(true));
      expect(streams.get('a')!.closed).toBe(true);
      streams.get('a')!.next({ data: { tick: 99 } });
      streams.get('b')!.next({ data: { tick: 2 } });
      await until(() => expect(text()).toBe('2'));
      await sleep(10);
      expect(text()).toBe('2');
    });
  });
});
