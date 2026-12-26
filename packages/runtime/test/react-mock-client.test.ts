import { describe } from 'vitest';
import { mockClientScenarios } from './mock-client-views.ts';
import type { View } from './scenarios.ts';
import { window } from './dom.ts';

const { Component, Suspense, StrictMode, startTransition, createElement } = await import('react');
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
  render(tree) {
    if (!root) {
      container = window.document.createElement('div') as unknown as HTMLElement;
      root = createRoot(container);
    }
    root.render(tree as never);
  },
  text: () => container?.textContent ?? '',
  reset() {},
  unmount() {
    root?.unmount();
    root = undefined;
  },
};

describe('screens on a mock client (React)', () => mockClientScenarios(view, bindings as never));
