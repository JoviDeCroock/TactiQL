import { Window } from 'happy-dom';
import { describe } from 'vitest';
import { laterScenarios } from './later/suite.ts';
import type { View } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}

const { Component, h, options, render } = await import('preact');
const { Suspense, memo, lazy } = await import('preact/compat');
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

const view: View = {
  h: h as never,
  Suspense,
  Boundary,
  effects: { useLayoutEffect: useLayoutEffect as never, useEffect: useEffect as never },
  render(tree) {
    container ??= window.document.createElement('div') as unknown as Element;
    render(tree as never, container);
  },
  text: () => container?.textContent ?? '',
  frames() {
    const original = options.requestAnimationFrame;
    const held: (() => void)[] = [];
    options.requestAnimationFrame = (callback) => void held.push(callback);
    const paint = () => {
      for (const frame of held.splice(0)) frame();
    };
    return {
      paint,
      release() {
        paint();
        options.requestAnimationFrame = original;
      },
    };
  },
  /** Clicks the button on screen: a fallback's retry. */
  reset() {
    (container!.querySelector('button') as unknown as { click(): void }).click();
  },
  unmount() {
    if (container) render(null, container);
    container = undefined;
  },
};

describe('<Later> (Preact)', () => laterScenarios(view, bindings, memo, lazy as never));
