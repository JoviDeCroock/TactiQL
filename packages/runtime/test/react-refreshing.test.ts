import { describe } from 'vitest';
import { refreshingFeedScenarios } from './refreshing-feeds.ts';
import { refreshingScenarios } from './refreshing.ts';
import { window } from './dom.ts';

const { Component, Suspense, StrictMode, createElement, useEffect, useLayoutEffect } = await import('react');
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

describe('isRefreshing: a request asking again for what is on screen (React)', () => {
  refreshingScenarios(
    {
      h: createElement as never,
      Suspense,
      react: true,
      StrictMode,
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
      unmount() {
        root?.unmount();
        root = undefined;
      },
    },
    bindings,
  );
});

describe('isRefreshing of a feed: a page asked again (React)', () => {
  refreshingFeedScenarios(
    {
      h: createElement as never,
      Suspense,
      react: true,
      StrictMode,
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
      unmount() {
        root?.unmount();
        root = undefined;
      },
    },
    bindings,
  );
});
