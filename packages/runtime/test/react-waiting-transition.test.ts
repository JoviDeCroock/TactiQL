/**
 * A transition to other arguments that waits for its request (a search, a tab), while the call site on screen renders
 * for another reason, and one whose answer comes with an error under data (`partial: true`). urql's hook makes the
 * request object of the render it runs last, so the screen's request was a new one to it, and was asked for again: with
 * `cache-and-network` once per answer, until the transition was done. Preact has no transitions.
 */
import { Window } from 'happy-dom';
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { cacheExchange as graphcache } from '@urql/exchange-graphcache';
import { afterEach, describe, expect, it } from 'vitest';
import type { OperationArtifact, QueryOptions } from '../src/index.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { StrictMode, Suspense, act, createElement: h, startTransition, useState } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Provider, startQuery } = await import('../src/react.ts');

const artifact: OperationArtifact = {
  kind: 'query',
  name: 'SearchQuery',
  id: 'waiting-transition',
  document:
    'query SearchQuery($term: String!) { search(term: $term) { __typename term orders { __typename total } accounts { __typename total } } }',
  typenames: ['Results', 'Group'],
};
interface Data {
  search: { term: string; orders: { total: number } | null; accounts: { total: number } | null };
}

/** The requests sent, by term; one for a term that starts with "slow" waits for `answer(term)`. */
function server() {
  const sent: string[] = [];
  const waiting = new Map<string, () => void>();
  const group = (total: number) => ({ __typename: 'Group', total });
  const fetch = (async (_url: unknown, init: { body: string }) => {
    const { term } = (JSON.parse(init.body) as { variables: { term: string } }).variables;
    sent.push(term);
    // (A macrotask, so a request that is asked for again and again ends the test, not its turn.)
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (term.startsWith('slow')) await new Promise<void>((resolve) => waiting.set(term, resolve));
    const failed = term === 'failing';
    return new Response(
      JSON.stringify({
        data: { search: { __typename: 'Results', term, orders: group(1), accounts: failed ? null : group(2) } },
        ...(failed ? { errors: [{ message: 'no accounts', path: ['search', 'accounts'] }] } : {}),
      }),
      { headers: { 'content-type': 'application/json' } },
    );
  }) as unknown as typeof globalThis.fetch;
  return { sent, fetch, answer: (term: string) => waiting.get(term)!() };
}

let unmount: (() => Promise<void>) | undefined;
afterEach(() => unmount?.());

async function start(cache: 'document' | 'graphcache', options: QueryOptions, strict = false) {
  const { sent, fetch, answer } = server();
  const client = new Client({
    url: 'http://localhost/graphql',
    preferGetMethod: false,
    exchanges: [
      cache === 'document' ? cacheExchange : graphcache({ keys: { Results: () => null, Group: () => null } }),
      fetchExchange,
    ],
    fetch,
  });
  let show!: (term: string) => void;
  let type!: (text: string) => void;
  function App() {
    const [term, setTerm] = useState('a');
    const [text, setText] = useState('');
    show = (next) => startTransition(() => setTerm(next));
    type = setText;
    const { search } = (startQuery as unknown as (...args: unknown[]) => Data)(artifact, { term }, options);
    return h('p', null, `${text}|${search.term} ${search.orders?.total} ${search.accounts?.total ?? 'none'}`);
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  unmount = () => act(async () => root.unmount());
  const app = h(Provider, { value: client }, h(Suspense, { fallback: 'loading' }, h(App)));
  /** Runs it and lets every answer that follows come in. */
  const step = async (run: () => void) => {
    await act(async () => run());
    for (let turn = 0; turn < 10; turn++) await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    return sent.splice(0);
  };
  expect(await step(() => root.render(strict ? h(StrictMode, null, app) : app))).toEqual(['a']);
  return { step, show, type, answer, text: () => container.textContent };
}

describe.each(['document', 'graphcache'] as const)('a transition that waits, on the %s cache', (cache) => {
  describe.each(['cache-and-network', 'network-only', 'cache-first'] as const)('%s', (requestPolicy) => {
    it.each([false, true])(
      'asks nothing again for what is on screen when it renders meanwhile (StrictMode: %s)',
      async (strict) => {
        const { step, show, type, answer, text } = await start(cache, { requestPolicy }, strict);
        const again = requestPolicy === 'cache-first' ? [] : ['a'];
        expect(await step(() => show('b'))).toEqual(['b']);
        expect(await step(() => show('a'))).toEqual(again);
        expect(await step(() => show('slow'))).toEqual(['slow']);
        expect(await step(() => type('x'))).toEqual([]);
        expect(await step(() => type('xy'))).toEqual([]);
        expect(text()).toBe('xy|a 1 2');
        expect(await step(() => answer('slow'))).toEqual([]);
        expect(text()).toBe('xy|slow 1 2');
        // Back on it, the policy is followed as before.
        expect(await step(() => show('a'))).toEqual(again);
        expect(text()).toBe('xy|a 1 2');
      },
    );

    it('sends once a request whose answer has an error under its data (partial: true)', async () => {
      const { step, show, text } = await start(cache, { requestPolicy, partial: true });
      expect(await step(() => show('failing'))).toEqual(['failing']);
      expect(text()).toBe('|failing 1 none');
      expect(await step(() => show('b'))).toEqual(['b']);
      expect(text()).toBe('|b 1 2');
    });
  });
});
