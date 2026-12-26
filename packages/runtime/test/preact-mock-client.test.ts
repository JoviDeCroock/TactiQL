import { Window } from 'happy-dom';
import { describe } from 'vitest';
import { mockClientScenarios } from './mock-client-views.ts';
import type { View } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}

const { Component, h, render } = await import('preact');
const { Suspense } = await import('preact/compat');
const bindings = await import('../src/preact.ts');

class Boundary extends Component<{ children?: unknown }, { error: Error | undefined }> {
  override state = { error: undefined as Error | undefined };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override render() {
    return this.state.error ? h('p', null, `error: ${this.state.error.message}`) : (this.props.children as never);
  }
}

let container: Element | undefined;

const view: View = {
  h: h as never,
  Suspense,
  Boundary,
  render(tree) {
    container ??= window.document.createElement('div') as unknown as Element;
    render(tree as never, container);
  },
  text: () => container?.textContent ?? '',
  reset() {},
  unmount() {
    if (container) render(null, container);
    container = undefined;
  },
};

describe('screens on a mock client (Preact)', () => mockClientScenarios(view, bindings as never));
