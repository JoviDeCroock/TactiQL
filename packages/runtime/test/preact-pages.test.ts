import { Window } from 'happy-dom';
import { describe } from 'vitest';
import { connectScenarios } from './connect.ts';
import { nestedScenarios } from './nested/suite.ts';
import { policyScenarios } from './policy.ts';
import type { View } from './scenarios.ts';
import { scenarios } from './scenarios/suite.ts';
import { verifyScenarios } from './verify-scenarios.ts';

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
const { createContext } = await import('preact');
const { useContext, useEffect, useLayoutEffect, useState } = await import('preact/hooks');
const bindings = await import('../src/preact.ts');

class Boundary extends Component<{ children?: unknown }, { error: Error | undefined }> {
  override state = { error: undefined as Error | undefined };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override render() {
    // A hand-written boundary: a click on its button resets it.
    const reset = () => this.setState({ error: undefined });
    return this.state.error
      ? h('p', null, h('button', { 'data-reset': '', onClick: reset }, `error: ${this.state.error.message}`))
      : (this.props.children as never);
  }
}

let container: Element | undefined;

const view: View = {
  h: h as never,
  Suspense,
  StrictMode,
  Boundary,
  render(tree) {
    if (!container) {
      container = window.document.createElement('div') as unknown as Element;
      window.document.body.appendChild(container as never);
    }
    render(tree as never, container);
  },
  text: () => container?.textContent ?? '',
  hooks: { createContext, useContext, useState } as never,
  effects: { useLayoutEffect: useLayoutEffect as never, useEffect: useEffect as never },
  unmount() {
    if (container) render(null, container);
    container?.remove();
    container = undefined;
  },
  reset() {
    (container?.querySelector('[data-reset]') as HTMLElement | null)?.click();
  },
};

describe('refetch and startPages (Preact)', () => {
  scenarios(view, bindings);
  scenarios(view, bindings, 'previous');
});

describe('the development check of hoisted arguments (Preact)', () => {
  verifyScenarios(view, bindings);
});

describe('definitions preloaded with connect(client), then rendered (Preact)', () => {
  connectScenarios(view, bindings);
});

describe('QueryBoundary, skipping, polling, keepPrevious, useAction and hydration (Preact)', () => {
  policyScenarios(view, bindings);
});

describe('feeds whose first page comes with their parent (Preact)', () => {
  nestedScenarios(view, bindings);
  nestedScenarios(view, bindings, 'previous');
});
