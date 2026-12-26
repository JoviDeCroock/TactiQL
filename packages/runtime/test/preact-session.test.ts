/**
 * `connect(signal)` read by a Preact component through `@preact/signals` (see
 * `session.ts`): no hook, it renders again when the signals it read change, and records
 * every value it renders.
 */
import { Window } from 'happy-dom';
import { sessionScenarios, type SessionReader } from './session.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}

const { h, render: renderInto } = await import('preact');
const { act } = await import('preact/test-utils');
const { useEffect, useState } = await import('preact/hooks');
await import('@preact/signals');

const reader: SessionReader = {
  name: 'a Preact component',
  async mount(render) {
    const seen: string[] = [];
    function Reader() {
      const text = render();
      seen.push(text);
      return h('p', null, text);
    }
    const root = document.createElement('div');
    document.body.appendChild(root as never);
    await act(() => renderInto(h(Reader, null), root as never));
    return {
      seen,
      text: () => root.textContent ?? '',
      unmount: () => act(() => renderInto(null, root as never)) as Promise<void>,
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
    const root = document.createElement('div');
    document.body.appendChild(root as never);
    await act(() => renderInto(h(Reader, null), root as never));
    return {
      seen,
      text: () => root.textContent ?? '',
      unmount: () => act(() => renderInto(null, root as never)) as Promise<void>,
    };
  },
  async change(update) {
    await act(update);
  },
};

sessionScenarios(reader);
