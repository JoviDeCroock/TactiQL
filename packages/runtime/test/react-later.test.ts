import { Window } from 'happy-dom';
import { describe } from 'vitest';
import { laterScenarios } from './later/suite.ts';
import type { View } from './scenarios.ts';

// react-dom decides whether it can use the DOM when it loads, so the window comes first.
const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}

const { Component, Suspense, StrictMode, startTransition, createElement, memo, lazy, useEffect, useLayoutEffect } =
  await import('react');
const { createRoot } = await import('react-dom/client');
const bindings = await import('../src/react.ts');

class Boundary extends Component<{ children?: unknown }, { error: Error | undefined }> {
  override state = { error: undefined as Error | undefined };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override render() {
    return this.state.error
      ? createElement('p', null, `error: ${this.state.error.message}`)
      : (this.props.children as never);
  }
}

let root: ReturnType<typeof createRoot> | undefined;
let container: HTMLElement | undefined;

const view: View = {
  h: createElement as never,
  Suspense,
  StrictMode,
  transition: startTransition,
  Boundary,
  effects: { useLayoutEffect: useLayoutEffect as never, useEffect: useEffect as never },
  render(tree) {
    if (!root) {
      container = window.document.createElement('div') as unknown as HTMLElement;
      root = createRoot(container);
    }
    root.render(tree as never);
  },
  text: () => container?.textContent ?? '',
  /** Clicks the button on screen: a fallback's retry. */
  reset() {
    (container!.querySelector('button') as unknown as { click(): void }).click();
  },
  unmount() {
    root?.unmount();
    root = undefined;
  },
};

describe('<Later> (React)', () => laterScenarios(view, bindings, memo, lazy as never));
