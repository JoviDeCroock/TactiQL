/**
 * A live query and a mounted hook of the same request share one request (React StrictMode, Preact; both caches); either may leave while the other keeps receiving results.
 */
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { effect } from '@preact/signals-core';
import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';
import type { CompiledDefinition } from '../src/client.ts';
import { connect } from '../src/signals.ts';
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
await import('@preact/signals');

const definition: CompiledDefinition = {
  arity: 0,
  artifact: {
    kind: 'query',
    name: 'SharedLiveAndHookQuery',
    id: 'shared-live-hook',
    document: 'query SharedLiveAndHookQuery { todos(limit: 1) { __typename id text } }',
    typenames: ['Todo'],
  },
  variables: () => [{}, undefined],
  read: (data) => (data as { todos: { text: string }[] }).todos,
};

describe.each(['React StrictMode', 'Preact'] as const)('%s', (framework) => {
  it.each([
    ['document cache', (): true => true],
    ['Graphcache', () => graphcache()],
  ] as const)(
    'shares requests across hook and live readers and survives either reader unmounting (%s)',
    async (_name, cache) => {
      const isReact = framework === 'React StrictMode';
      const bindings = isReact ? await import('../src/react.ts') : await import('../src/preact.ts');
      const h = (isReact ? react.createElement : preact.h) as (...args: any[]) => any;
      const server = createServer();
      const client = server.client(cache());
      const api = connect(client);
      const live = api.live(definition);
      const text = (data: unknown) => (data as { text: string }[] | undefined)?.[0]?.text ?? 'loading';
      const subscribe = (changed: () => void) =>
        effect(() => {
          void live.data.value;
          changed();
        });
      const ReactLive = () => h('p', null, text(react.useSyncExternalStore(subscribe, () => live.data.peek())));
      const PreactLive = () => h('p', null, text(live.data.value));
      const Hook = () => h('p', null, text(bindings.startQuery(definition)));
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = isReact ? reactDOM.createRoot(container) : undefined;
      function render(showHook: boolean, showLive: boolean) {
        const tree = h(
          bindings.Provider,
          { value: client },
          showHook && h(bindings.QueryBoundary, { key: 'query', pending: 'loading', fallback: 'failed' }, h(Hook)),
          showLive && h(isReact ? ReactLive : PreactLive, { key: 'live' }),
        );
        if (root) root.render(h(react.StrictMode, null, tree));
        else preact.render(tree, container);
      }
      const screen = () => [...container.querySelectorAll('p')].map((p) => p.textContent);
      try {
        render(true, true);
        await until(() => expect(screen()).toEqual(['t1', 't1']));
        expect(server.requests).toHaveLength(1);
        render(false, true);
        await until(() => expect(screen()).toEqual(['t1']));
        server.revise('!');
        await api.fetch(definition);
        await until(() => expect(screen()).toEqual(['t1!']));
        expect(server.requests).toHaveLength(2);
        render(true, false);
        await until(() => expect(screen()).toEqual(['t1!']));
        server.revise('!!');
        await api.fetch(definition);
        await until(() => expect(screen()).toEqual(['t1!!']));
        expect(server.requests).toHaveLength(3);
      } finally {
        if (root) root.unmount();
        else preact.render(null, container);
        container.remove();
        live.dispose();
      }
    },
  );
});
