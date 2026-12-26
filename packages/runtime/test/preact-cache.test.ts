import { Window } from 'happy-dom';
import { describe } from 'vitest';
import { cacheScenarios } from './cache/suite.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}

const { Component, h, render, options } = await import('preact');
const { Suspense, StrictMode } = await import('preact/compat');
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

describe('cache updates (Preact)', () => {
  cacheScenarios(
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
      unmount() {
        if (container) render(null, container);
        container = undefined;
      },
    },
    bindings,
  );
});

describe('cache updates (Preact), a { previous } feed', () => {
  cacheScenarios(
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
      unmount() {
        if (container) render(null, container);
        container = undefined;
      },
    },
    bindings,
    'previous',
  );
});
