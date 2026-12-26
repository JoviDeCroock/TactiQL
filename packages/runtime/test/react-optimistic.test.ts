import { describe } from 'vitest';
import { optimisticScenarios } from './optimistic/suite.ts';
import { window } from './dom.ts';

const { Component, StrictMode, Suspense, createElement } = await import('react');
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

describe('optimistic updates (React)', () => {
  optimisticScenarios(
    {
      h: createElement as never,
      Suspense,
      StrictMode,
      react: true,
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
