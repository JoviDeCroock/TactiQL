/**
 * `connect(signal)` read by a React component (see `session.ts`). `@preact/signals-react`
 * is not installed here: the component subscribes the way its `useSignals()` does, with an
 * `effect` behind `useSyncExternalStore`, and records every value it renders.
 */
import { Window } from 'happy-dom';
import { computed, effect } from '@preact/signals-core';
import { sessionScenarios, type SessionReader } from './session.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { StrictMode, act, createElement: h, useEffect, useState, useSyncExternalStore } = await import('react');
const { createRoot } = await import('react-dom/client');

const reader: SessionReader = {
  name: 'a React component',
  async mount(render) {
    const seen: string[] = [];
    const shown = computed(render);
    function Reader() {
      const text = useSyncExternalStore(
        (changed) =>
          effect(() => {
            void shown.value;
            changed();
          }),
        () => shown.peek(),
      );
      seen.push(text);
      return h('p', null, text);
    }
    const container = document.createElement('div');
    const root = createRoot(container as never);
    await act(() => root.render(h(StrictMode, null, h(Reader, null))));
    return {
      seen,
      text: () => container.textContent ?? '',
      unmount: async () => {
        await act(() => root.unmount());
      },
    };
  },
  async mountEffect(setup) {
    const seen: string[] = [];
    function Reader() {
      const [text, setText] = useState('');
      useEffect(() => setup(setText), []);
      seen.push(text);
      return h('p', null, text);
    }
    const container = document.createElement('div');
    const root = createRoot(container as never);
    await act(() => root.render(h(StrictMode, null, h(Reader, null))));
    return {
      seen,
      text: () => container.textContent ?? '',
      unmount: async () => {
        await act(() => root.unmount());
      },
    };
  },
  async change(update) {
    await act(update);
  },
};

sessionScenarios(reader);
