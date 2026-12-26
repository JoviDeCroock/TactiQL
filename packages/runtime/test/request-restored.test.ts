/**
 * Why did it fetch, for data the server rendered: urql's `ssrExchange` with
 * `staleWhileRevalidate` hands out what the server's HTML carried and asks the network again
 * at once. That request is `stale`, `restored` (after the operation the restored data
 * answered), not a second `mount` or the cache asking by itself. A live query, a React and a
 * Preact component (StrictMode, two readers of the key); urql's document cache and Graphcache.
 *
 * `ssrExchange` asks again once per key, for the first operation that reaches it: for a
 * component that is the read of a render that suspends and starts over, and urql lets go of
 * that request when the render's operation ends. tactiql then asks once more, for the reader
 * that subscribes next (never for its own `cache-only` read), and the log says the same.
 */
import { effect } from '@preact/signals-core';
import { Client, cacheExchange, fetchExchange, ssrExchange, type Exchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { afterEach, describe, expect, it } from 'vitest';
import { connect } from '../src/signals.ts';
import { lineOf, requestLog, type RequestLog } from '../src/testing.ts';
import { createServer, until } from './scenarios.ts';
import { texts, todos } from './session.ts';
import { mount } from './framework-views.ts';

const clear: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of clear.splice(0)) cleanup();
});

const caches = [
  ['document cache', (): Exchange => cacheExchange],
  ['Graphcache', (): Exchange => graphcache()],
] as const;

/**
 * urql keeps which keys `ssrExchange` asked again in its module, for every instance: each
 * test restores a key of its own (`todos(limit)`) so that one test's refresh does not hide
 * the next one's.
 */
let nextLimit = 2;

/** A browser client restoring what a server rendered with `todos(limit)`, and its request log. */
async function restoredClient(cache: () => Exchange) {
  const limit = nextLimit++;
  const server = createServer();
  const make = (ssr: ReturnType<typeof ssrExchange>) =>
    new Client({
      url: 'http://localhost/graphql',
      exchanges: [cache(), ssr, fetchExchange],
      fetch: server.fetch,
      preferGetMethod: false,
    });
  const rendering = ssrExchange({ isClient: false });
  await connect(make(rendering)).fetch(todos, limit);
  const client = make(
    ssrExchange({ isClient: true, initialState: rendering.extractData(), staleWhileRevalidate: true }),
  );
  return {
    server,
    client,
    log: requestLog(client),
    limit,
    shownText: server.todos
      .slice(0, limit)
      .map((todo) => todo.text)
      .join(' '),
  };
}

/** What reached the server, and why. */
const sent = (log: RequestLog) => log.filter((entry) => entry.outcome === 'network');

describe.each(caches)('%s', (name, cache) => {
  it('the request log tells why a live query over restored data asked the network: stale, restored', async () => {
    const { server, client, log, limit, shownText } = await restoredClient(cache);
    const list = connect(client).live(todos, limit);
    const shown: string[] = [];
    const stop = effect(() => void shown.push(texts(list.data.value) ?? '-'));
    clear.push(stop);
    // Restored at once, no request needed for it.
    expect(shown[0]).toBe(shownText);
    await until(() => expect(server.requests).toHaveLength(2));
    await until(() => expect(sent(log)).toHaveLength(1));
    const [refresh] = sent(log);
    expect(lineOf(refresh!)).toMatch(/^query session_todosQuery \(stale: restored\) after \d+$/);
    expect(refresh!.detail).toBe('restored');
    expect(log.find((entry) => entry.id === refresh!.after)?.reason).toBe('mount');
  });

  const variants = [
    ['react', 'one reader'],
    ['react', 'StrictMode'],
    ['react', 'two readers'],
    ['preact', 'one reader'],
    ['preact', 'two readers'],
  ] as const;
  it.each(variants)(
    'the request log tells why a %s component over restored data asked the network: stale, restored, once (%s)',
    async (framework, variant) => {
      const { server, client, log, limit, shownText } = await restoredClient(cache);
      const { bindings, h, Suspense, StrictMode, commit, text, unmount } = mount(framework);
      clear.push(unmount);
      function List() {
        return h('p', null, texts(bindings.startQuery(todos, limit)));
      }
      const readers = variant === 'two readers' ? [h(List, { key: 1 }), h(List, { key: 2 })] : [h(List, { key: 1 })];
      const tree = h(bindings.Provider, { value: client }, h(Suspense, { fallback: 'Loading' }, ...readers));
      commit(variant === 'StrictMode' ? h(StrictMode, null, tree) : tree);
      await until(() => expect(text()).toBe(variant === 'two readers' ? shownText + shownText : shownText));
      await until(() => expect(server.requests).toHaveLength(2));
      await until(() => expect(sent(log)).toHaveLength(1));
      expect(lineOf(sent(log)[0]!)).toMatch(/^query session_todosQuery \(stale: restored\) after \d+$/);
      // Once: the server's render and this refresh.
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(server.requests).toHaveLength(2);
    },
  );
});
