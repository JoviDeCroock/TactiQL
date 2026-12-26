/** React and Preact views: a tree under a `Provider` and a `QueryBoundary` that shows `Error: <message>`, in either framework. */
import { Window } from 'happy-dom';
import type { Client } from '@urql/core';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
const react = await import('react');
const reactDOM = await import('react-dom/client');
const preact = await import('preact');
const preactCompat = await import('preact/compat');
const reactBindings = await import('../src/react.ts');
const preactBindings = await import('../src/preact.ts');

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type Framework = 'react' | 'preact';
export const frameworks: Framework[] = ['react', 'preact'];

export function mount(framework: Framework) {
  const bindings = (framework === 'react' ? reactBindings : preactBindings) as any;
  const h = (framework === 'react' ? react.createElement : preact.h) as (...args: any[]) => any;
  const Suspense = framework === 'react' ? react.Suspense : preactCompat.Suspense;
  const lazy = framework === 'react' ? react.lazy : preactCompat.lazy;
  const memo = framework === 'react' ? react.memo : preactCompat.memo;
  const forwardRef = framework === 'react' ? react.forwardRef : preactCompat.forwardRef;
  const StrictMode = framework === 'react' ? react.StrictMode : (props: { children: unknown }) => props.children;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = framework === 'react' ? reactDOM.createRoot(container) : undefined;
  const commit = (tree: any) => (root ? root.render(tree) : preact.render(tree, container));
  const unmount = () => {
    if (root) root.unmount();
    else preact.render(null, container);
    container.remove();
  };
  const app = (client: Client, ...children: any[]) =>
    h(
      bindings.Provider,
      { value: client },
      h(
        bindings.QueryBoundary,
        { pending: h('p', null, 'Loading'), fallback: (error: Error) => h('p', null, `Error: ${error.message}`) },
        h(Suspense, { fallback: h('p', null, 'Loading') }, ...children),
      ),
    );
  const render = (client: Client, ...children: any[]) => commit(app(client, ...children));
  return {
    bindings,
    h,
    Suspense,
    lazy,
    memo,
    forwardRef,
    StrictMode,
    commit,
    app,
    render,
    unmount,
    text: () => container.textContent ?? '',
    react,
    preact,
    preactCompat,
  };
}
