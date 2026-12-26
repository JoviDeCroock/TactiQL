import { describe } from 'vitest';
import { cacheScenarios } from './cache/suite.ts';
import { window } from './dom.ts';

const { Component, Suspense, StrictMode, createElement } = await import('react');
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

describe('cache updates (React)', () => {
  cacheScenarios(
    {
      h: createElement as never,
      Suspense,
      StrictMode,
      Boundary,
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

describe('cache updates (React), a { previous } feed', () => {
  cacheScenarios(
    {
      h: createElement as never,
      Suspense,
      StrictMode,
      Boundary,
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
    'previous',
  );
});
