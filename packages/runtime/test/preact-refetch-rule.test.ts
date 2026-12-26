import { describe } from 'vitest';
import { refetchRuleScenarios } from './refetch-rule.ts';
import { window } from './dom.ts';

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

describe('what is asked again after a mutation (Preact)', () => {
  refetchRuleScenarios(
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
