import { Window } from 'happy-dom';
import { describe } from 'vitest';
import { connectScenarios } from './connect.ts';
import { nestedScenarios } from './nested/suite.ts';
import { policyScenarios } from './policy.ts';
import type { View } from './scenarios.ts';
import { scenarios } from './scenarios/suite.ts';
import { verifyScenarios } from './verify-scenarios.ts';

// react-dom decides whether it can use the DOM when it loads, so the window comes first.
const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}

const {
  Component,
  Suspense,
  StrictMode,
  startTransition,
  createElement,
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} = await import('react');
const { createRoot } = await import('react-dom/client');
const bindings = await import('../src/react.ts');

class Boundary extends Component<{ children?: unknown }, { error: Error | undefined }> {
  override state = { error: undefined as Error | undefined };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override render() {
    // A hand-written boundary: a click on its button resets it.
    const reset = () => this.setState({ error: undefined });
    return this.state.error
      ? createElement(
          'p',
          null,
          createElement('button', { 'data-reset': '', onClick: reset }, `error: ${this.state.error.message}`),
        )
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
  render(tree) {
    if (!root) {
      container = window.document.createElement('div') as unknown as HTMLElement;
      window.document.body.appendChild(container as never);
      root = createRoot(container);
    }
    root.render(tree as never);
  },
  text: () => container?.textContent ?? '',
  hooks: { createContext, useContext, useState } as never,
  effects: { useLayoutEffect: useLayoutEffect as never, useEffect: useEffect as never },
  unmount() {
    root?.unmount();
    root = undefined;
    container?.remove();
  },
  reset() {
    (container?.querySelector('[data-reset]') as HTMLElement | null)?.click();
  },
};

describe('refetch and startPages (React)', () => {
  scenarios(view, bindings);
  scenarios(view, bindings, 'previous');
});

describe('the development check of hoisted arguments (React)', () => {
  verifyScenarios(view, bindings);
});

describe('definitions preloaded with connect(client), then rendered (React)', () => {
  connectScenarios(view, bindings);
});

describe('QueryBoundary, skipping, polling, keepPrevious, useAction and hydration (React)', () => {
  policyScenarios(view, bindings);
});

describe('feeds whose first page comes with their parent (React)', () => {
  nestedScenarios(view, bindings);
  nestedScenarios(view, bindings, 'previous');
});
