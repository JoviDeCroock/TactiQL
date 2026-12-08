/**
 * Why did it fetch, for data the server rendered: urql's `ssrExchange` with
 * `staleWhileRevalidate` hands out what the server's HTML carried and asks the network again
 * at once. That request is `stale`, `restored` (after the operation the restored data
 * answered), not a second `mount` or the cache asking by itself. A live query, a React and a
 * Preact component; urql's document cache and Graphcache.
 *
 * Found, not fixed: `ssrExchange` asks again once per key, for the first operation that
 * reaches it. Behind Graphcache that is nogql's synchronous `cache-only` read (Graphcache
 * passes a miss on), and a component subscribes after urql's re-ask is dropped for an
 * operation nothing reads: no refresh is sent then. Those cases are `it.fails` until it is.
 */
import { Window } from 'happy-dom';
import { effect } from '@preact/signals-core';
import { Client, cacheExchange, fetchExchange, ssrExchange, type Exchange } from '@urql/core';
import { cacheExchange as graphcache } from '@urql/exchange-graphcache';
import { afterEach, describe, expect, it } from 'vitest';
import { connect } from '../src/signals.ts';
import { lineOf, requestLog, type RequestLog } from '../src/testing.ts';
import { createServer, until } from './scenarios.ts';
import { texts, todos } from './session.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
}
const react = await import('react');
const reactDOM = await import('react-dom/client');
const preact = await import('preact');
const preactCompat = await import('preact/compat');

const clear: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of clear.splice(0)) cleanup();
});

const caches = [['document cache', (): Exchange => cacheExchange], ['Graphcache', (): Exchange => graphcache()]] as const;

/** A browser client restoring what a server rendered with `todos(2)`, and its request log. */
async function restoredClient(cache: () => Exchange) {
  const server = createServer();
  const make = (ssr: ReturnType<typeof ssrExchange>) =>
    new Client({ url: 'http://localhost/graphql', exchanges: [cache(), ssr, fetchExchange], fetch: server.fetch, preferGetMethod: false });
  const rendering = ssrExchange({ isClient: false });
  await connect(make(rendering)).fetch(todos, 2);
  const client = make(ssrExchange({ isClient: true, initialState: rendering.extractData(), staleWhileRevalidate: true }));
  return { server, client, log: requestLog(client) };
}

/** What reached the server, and why. */
const sent = (log: RequestLog) => log.filter((entry) => entry.outcome === 'network');

describe.each(caches)('%s', (name, cache) => {
  const known = (lost: boolean) => (lost ? it.fails : it);

  known(name === 'Graphcache')('the request log tells why a live query over restored data asked the network: stale, restored', async () => {
    const { server, client, log } = await restoredClient(cache);
    const list = connect(client).live(todos, 2);
    const shown: string[] = [];
    const stop = effect(() => void shown.push(texts(list.data.value) ?? '-'));
    clear.push(stop);
    // Restored at once, no request needed for it.
    expect(shown[0]).toBe('t1 t2');
    await until(() => expect(server.requests).toHaveLength(2));
    await until(() => expect(sent(log)).toHaveLength(1));
    const [refresh] = sent(log);
    expect(lineOf(refresh!)).toMatch(/^query session_todosQuery \(stale: restored\) after \d+$/);
    expect(refresh!.detail).toBe('restored');
    expect(log.find((entry) => entry.id === refresh!.after)?.reason).toBe('mount');
  });

  it.fails.each(['react', 'preact'] as const)('the request log tells why a %s component over restored data asked the network: stale, restored', async (framework) => {
    const { server, client, log } = await restoredClient(cache);
    const bindings = framework === 'react' ? await import('../src/react.ts') : await import('../src/preact.ts');
    const jsx = (framework === 'react' ? react.createElement : preact.h) as (...args: any[]) => any;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = framework === 'react' ? reactDOM.createRoot(container) : undefined;
    function List() {
      return jsx('p', null, texts(bindings.startQuery(todos, 2)));
    }
    const tree = jsx(bindings.Provider, { value: client }, jsx(framework === 'react' ? react.Suspense : preactCompat.Suspense, { fallback: 'Loading' }, jsx(List, null)));
    if (root) root.render(tree);
    else preact.render(tree, container);
    clear.push(() => {
      if (root) root.unmount();
      else preact.render(null, container);
      container.remove();
    });
    await until(() => expect(container.textContent).toBe('t1 t2'));
    await until(() => expect(server.requests).toHaveLength(2));
    await until(() => expect(sent(log)).toHaveLength(1));
    expect(lineOf(sent(log)[0]!)).toMatch(/^query session_todosQuery \(stale: restored\) after \d+$/);
  });
});
