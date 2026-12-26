/**
 * A live query and a mounted hook of the same request share one request (React StrictMode, Preact; both caches); either may leave while the other keeps receiving results.
 */
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { effect } from '@preact/signals-core';
import { describe, expect, it } from 'vitest';
import type { CompiledDefinition } from '../src/client.ts';
import { connect } from '../src/signals.ts';
import { createServer, until } from './scenarios.ts';
import { frameworks, mount } from './framework-views.ts';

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

describe.each(frameworks)('%s', (framework) => {
  it.each([
    ['document cache', (): true => true],
    ['Graphcache', () => graphcache()],
  ] as const)(
    'shares requests across hook and live readers and survives either reader unmounting (%s)',
    async (_name, cache) => {
      const { bindings, h, react, StrictMode, commit, container, unmount } = mount(framework);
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
      function render(showHook: boolean, showLive: boolean) {
        const tree = h(
          bindings.Provider,
          { value: client },
          showHook && h(bindings.QueryBoundary, { key: 'query', pending: 'loading', fallback: 'failed' }, h(Hook)),
          showLive && h(framework === 'react' ? ReactLive : PreactLive, { key: 'live' }),
        );
        commit(h(StrictMode, null, tree));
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
        unmount();
        live.dispose();
      }
    },
  );
});
