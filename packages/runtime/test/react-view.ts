/** The view the shared scenarios run on in React. */
import type { View } from './scenarios.ts';
import { window } from './dom.ts';

const React = await import('react');
const { Component, createElement, createContext, useContext, useEffect, useLayoutEffect, useState } = React;
const { createRoot } = await import('react-dom/client');
export const bindings = await import('../src/react.ts');

class Boundary extends Component<{ children?: unknown }, { error: Error | undefined }> {
  override state = { error: undefined as Error | undefined };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override render() {
    // A hand-written boundary: a click on its button resets it.
    const reset = () => this.setState({ error: undefined });
    return this.state.error
      ? createElement('p', null, createElement('button', { onClick: reset }, `error: ${this.state.error.message}`))
      : (this.props.children as never);
  }
}

let root: ReturnType<typeof createRoot> | undefined;
let container: HTMLElement | undefined;

export const view: View = {
  h: createElement as never,
  Suspense: React.Suspense,
  StrictMode: React.StrictMode,
  react: true,
  transition: React.startTransition,
  Boundary,
  render(tree) {
    if (!root) {
      container = window.document.createElement('div') as unknown as HTMLElement;
      window.document.body.appendChild(container as never);
      root = createRoot(container);
    }
    root.render(tree as never);
  },
  text: () => container?.textContent ?? '',
  hooks: { createContext, useContext, useState } as never,
  effects: { useLayoutEffect: useLayoutEffect as never, useEffect: useEffect as never },
  unmount() {
    root?.unmount();
    root = undefined;
    container?.remove();
  },
  reset() {
    container!.querySelector('button')!.click();
  },
};
