/**
 * Preact: a computed reader of a live query that suspended and was removed leaves no request running, and a later argument change starts none.
 */
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { Window } from 'happy-dom';
import { expect, it } from 'vitest';
import type { CompiledDefinition } from '../src/client.ts';
import { connect } from '../src/signals.ts';
import { until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
const { h, render } = await import('preact');
const { Suspense } = await import('preact/compat');
const { act } = await import('preact/test-utils');
const { computed, signal } = await import('@preact/signals');

const definition: CompiledDefinition = {
  arity: 1,
  artifact: {
    kind: 'query',
    name: 'SuspendedComputedQuery',
    id: 'suspended-computed',
    document: 'query SuspendedComputedQuery($limit: Int) { todos(limit: $limit) { __typename id } }',
    typenames: ['Todo'],
  },
  variables: (limit) => [{ limit }, limit],
  read: (data) => (data as { todos: { id: string }[] }).todos,
};

it.each([
  ['document cache', () => cacheExchange],
  ['Graphcache', () => graphcache()],
] as const)('removing a suspended Preact reader releases a computed over live data (%s)', async (_name, cache) => {
  const requests: { signal: AbortSignal; release: (response: Response) => void }[] = [];
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: [cache(), fetchExchange],
    fetch: (_url, init) => new Promise<Response>((release) => requests.push({ signal: init!.signal!, release })),
  });
  const limit = signal(1);
  const live = connect(client).live(definition, limit);
  const count = computed(() => (live.data.value as unknown[] | undefined)?.length);
  let wake!: () => void;
  const pending = new Promise<void>((resolve) => {
    wake = resolve;
  });
  let suspended = true;
  function Reader() {
    const size = count.value;
    if (suspended) throw pending;
    return h('p', null, size);
  }
  const container = document.createElement('div');
  try {
    await act(() => render(h(Suspense, { fallback: 'suspended' }, h(Reader, null)), container));
    expect(container.textContent).toBe('suspended');
    await act(() => render(null, container));
    const sent = requests.length;
    limit.value = 2;
    await until(() => expect(requests.map((request) => request.signal.aborted)).toEqual(Array(sent).fill(true)));
    expect(container.textContent).toBe('');
    expect(requests).toHaveLength(sent);
  } finally {
    suspended = false;
    wake();
    await act(() => render(null, container));
    live.dispose();
    for (const request of requests) request.release(Response.json({ data: { todos: [] } }));
  }
});
