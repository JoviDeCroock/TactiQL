import { Window } from 'happy-dom';
import { describe } from 'vitest';
import { cacheScenarios } from './cache/suite.ts';

// react-dom decides whether it can use the DOM when it loads, so the window comes first.
const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}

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
