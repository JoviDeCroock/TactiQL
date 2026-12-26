import { describe } from 'vitest';
import { optimisticScenarios } from './optimistic/suite.ts';
import { window } from './dom.ts';

const { Component, h, render } = await import('preact');
const { StrictMode, Suspense } = await import('preact/compat');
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

describe('optimistic updates (Preact)', () => {
  optimisticScenarios(
    {
      h: h as never,
      Suspense,
      StrictMode,
      Boundary,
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
