import { Window } from 'happy-dom';
import { describe } from 'vitest';
import { refreshingFeedScenarios } from './refreshing-feeds.ts';
import { refreshingScenarios } from './refreshing.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}

const { Component, h, render } = await import('preact');
const { Suspense, StrictMode } = await import('preact/compat');
const { useEffect, useLayoutEffect } = await import('preact/hooks');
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

describe('isRefreshing: a request asking again for what is on screen (Preact)', () => {
  refreshingScenarios(
    {
      h: h as never,
      Suspense,
      StrictMode,
      Boundary,
      effects: { useLayoutEffect: useLayoutEffect as never, useEffect: useEffect as never },
      render(tree) {
        container ??= window.document.createElement('div') as unknown as Element;
        render(tree as never, container);
      },
      text: () => container?.textContent ?? '',
      unmount() {
        if (container) render(null, container);
        container = undefined;
      },
    },
    bindings,
  );
});

describe('isRefreshing of a feed: a page asked again (Preact)', () => {
  refreshingFeedScenarios(
    {
      h: h as never,
      Suspense,
      StrictMode,
      Boundary,
      effects: { useLayoutEffect: useLayoutEffect as never, useEffect: useEffect as never },
      render(tree) {
        container ??= window.document.createElement('div') as unknown as Element;
        render(tree as never, container);
      },
      text: () => container?.textContent ?? '',
      unmount() {
        if (container) render(null, container);
        container = undefined;
      },
    },
    bindings,
  );
});
