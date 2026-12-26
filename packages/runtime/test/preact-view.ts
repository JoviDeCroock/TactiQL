/** The view the shared scenarios run on in Preact. It has no `StrictMode`: preact/compat's is a Fragment. */
import type { View } from './scenarios.ts';
import { window } from './dom.ts';

const { Component, createContext, h, options, render } = await import('preact');
const { Suspense } = await import('preact/compat');
const { useContext, useEffect, useLayoutEffect, useState } = await import('preact/hooks');
export const bindings = await import('../src/preact.ts');

class Boundary extends Component<{ children?: unknown }, { error: Error | undefined }> {
  override state = { error: undefined as Error | undefined };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override render() {
    // A hand-written boundary: a click on its button resets it.
    const reset = () => this.setState({ error: undefined });
    return this.state.error
      ? h('p', null, h('button', { onClick: reset }, `error: ${this.state.error.message}`))
      : (this.props.children as never);
  }
}

let container: Element | undefined;

export const view: View = {
  h: h as never,
  Suspense,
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
    container!.querySelector('button')!.click();
  },
};

/** `View.frames`, for the scenarios that hold a frame. */
export function frames() {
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
}
