/**
 * A subscription event that arrives while a React transition that changes its reducer is
 * suspended: it is folded with the reducer of the render on screen. Preact has no transitions.
 */
import { Window } from 'happy-dom';
import { Client, subscriptionExchange, type ExecutionResult } from '@urql/core';
import { expect, it } from 'vitest';
import type { OperationArtifact } from '../src/index.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { Suspense, act, createElement: h, startTransition, useState } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Provider, startSubscription } = await import('../src/react.ts');
// A module with a subscription installs the store of mutations, as compiled code does (features.ts).
(await import('../src/mutations.ts')).installMutations();

it('folds a subscription event with the reducer of the committed React view during a suspended transition', async () => {
  let send: ((event: ExecutionResult) => void) | undefined;
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: [
      subscriptionExchange({
        forwardSubscription: () => ({
          subscribe(sink) {
            send = (event) => sink.next(event);
            return { unsubscribe() {} };
          },
        }),
      }),
    ],
  });
  const artifact: OperationArtifact = {
    kind: 'subscription',
    name: 'ReviewTickSubscription',
    id: 'review-tick',
    document: 'subscription ReviewTickSubscription { tick }',
  };
  const pending = new Promise<never>(() => {});
  let suspended = false;
  let change: ((label: string) => void) | undefined;
  function App() {
    const [label, setLabel] = useState('current');
    change = setLabel;
    const subscribe = startSubscription() as (...args: unknown[]) => string | undefined;
    const value = subscribe(artifact, 'tick', {}, (_previous: string | undefined, tick: number) => label + ':' + tick);
    if (label === 'pending') {
      suspended = true;
      throw pending;
    }
    return h('p', null, value ?? 'waiting');
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(h(Provider, { value: client }, h(Suspense, { fallback: 'suspended' }, h(App)))));
    expect(container.textContent).toBe('waiting');
    expect(send).toBeDefined();
    await act(async () => startTransition(() => change!('pending')));
    expect(suspended).toBe(true);
    expect(container.textContent).toBe('waiting');
    await act(async () => send!({ data: { tick: 1 } }));
    expect(container.textContent).toBe('current:1');
  } finally {
    await act(async () => root.unmount());
  }
});
