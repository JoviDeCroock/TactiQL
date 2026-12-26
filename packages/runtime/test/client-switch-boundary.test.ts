/**
 * A component rendered under another client (`<Provider value={b}>` after `a`) starts over
 * there: a `QueryBoundary` that shows the first-load error of `a` starts its tree over on
 * `b`, and a subscription folded with a reducer keeps no event of `a`. An error of the
 * client that is still above stays until retry.
 */
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { Client, cacheExchange, subscriptionExchange, type ExecutionResult } from '@urql/core';
import { afterEach, describe, expect, it } from 'vitest';
import { frameworks, mount } from './framework-views.ts';
import { createServer, until } from './scenarios.ts';
import type { OperationArtifact } from '../src/index.ts';

const clear: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of clear.splice(0)) cleanup();
});

const todos: OperationArtifact = {
  kind: 'query',
  name: 'SwitchTodosQuery',
  id: 'switch-todos',
  document: 'query SwitchTodosQuery($limit: Int) { todos(limit: $limit) { __typename id text } }',
  typenames: ['Todo'],
};
const tick: OperationArtifact = {
  kind: 'subscription',
  name: 'TickSubscription',
  id: 'tick',
  document: 'subscription TickSubscription { tick }',
};
let limit = 9100;

describe.each(frameworks)('%s', (framework) => {
  describe.each([
    ['document cache', (): true => true],
    ['Graphcache', () => graphcache()],
  ] as const)('%s', (_cache, cache) => {
    it('a subscription folded with a reducer starts over on the new client: no event of the old client stays in the value', async () => {
      const view = mount(framework);
      clear.push(view.unmount);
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
      const seen: string[] = [];
      function Ticks() {
        const subscribe = view.bindings.startSubscription() as (...args: unknown[]) => number[] | undefined;
        const all = subscribe(tick, 'tick', {}, (list: number[] = [], next: number) => [...list, next]);
        const shown = all === undefined ? 'waiting' : all.join(',');
        seen.push(shown);
        return view.h('p', null, shown);
      }
      view.render(clientA, view.h(Ticks, null));
      await until(() => expect(streams.has('a')).toBe(true));
      streams.get('a')!.next({ data: { tick: 1 } });
      streams.get('a')!.next({ data: { tick: 2 } });
      await until(() => expect(view.text()).toBe('1,2'));
      seen.length = 0;
      view.render(clientB, view.h(Ticks, null));
      await until(() => expect(streams.has('b')).toBe(true));
      await until(() => expect(view.text()).toBe('waiting'));
      streams.get('b')!.next({ data: { tick: 7 } });
      await until(() => expect(view.text()).toBe('7'));
      expect(seen.filter((shown) => /[12]/.test(shown))).toEqual([]);
    });

    it("the old client's first-load error does not stay under the new client: the tree starts over there", async () => {
      const view = mount(framework);
      clear.push(view.unmount);
      const a = createServer(3);
      const b = createServer(3);
      b.revise(' (b)');
      a.failIf = () => true;
      const clientA = a.client(cache());
      const clientB = b.client(cache());
      const mine = ++limit;
      function List() {
        const list = (view.bindings.startQuery(todos, { limit: mine }) as { todos: { text: string }[] }).todos;
        return view.h('p', null, list.map((row) => row.text).join(','));
      }
      view.render(clientA, view.h(List, null));
      await until(() => expect(view.text()).toMatch(/^Error: /));
      // Signed out, signed in as someone else: the same tree under another client.
      view.render(clientB, view.h(List, null));
      await until(() => expect(view.text()).toBe('t1 (b),t2 (b),t3 (b)'));
      expect(b.requests).toHaveLength(1);
    });

    it('an error of the client that is still above stays when the tree renders again, until retry', async () => {
      const view = mount(framework);
      clear.push(view.unmount);
      const a = createServer(3);
      a.failIf = () => true;
      const clientA = a.client(cache());
      const mine = ++limit;
      function List() {
        const list = (view.bindings.startQuery(todos, { limit: mine }) as { todos: { text: string }[] }).todos;
        return view.h('p', null, list.map((row) => row.text).join(','));
      }
      view.render(clientA, view.h(List, null));
      await until(() => expect(view.text()).toMatch(/^Error: /));
      const shown = view.text();
      const asked = a.requests.length;
      a.failIf = () => false;
      view.render(clientA, view.h(List, null));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(view.text()).toBe(shown);
      expect(a.requests).toHaveLength(asked);
    });
  });
});
