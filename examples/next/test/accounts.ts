/** What the tests of a page shown to two accounts share: each account's fixture, the page as the server sends it, the browser. */
import { Hydrate } from '@tactiql/runtime/react';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import type { ClientFixture } from '../src/graphql.testing';

/** What each account's fixture was asked: `alice todo t1`, `bob comments 5`. */
export const asked: string[] = [];
export const fixture = (account: string, name: string) => ({
  query: {
    todo: ({ id }) => (asked.push(`${account} todo ${id}`), {
      id, text: 'Write tests', status: account === 'alice' ? 'OPEN' : 'DONE',
      author: { id: 'u1', name: 'Ada', avatar: ({ size }) => `/ada-${size}.png` },
      comments: ({ first }) => (asked.push(`${account} comments ${first}`), [{ id: `c-${account}`, body: `${name}'s note`, author: { id: account, name, avatar: ({ size }) => `/${account}-${size}.png` } }]),
    }),
    todos: [],
  },
}) satisfies ClientFixture;

/** The page's `<Hydrate>` as React Server Components resolve it: the boundary with the payload. */
export async function resolveHydrate(node: ReactNode): Promise<ReactNode> {
  if (!isValidElement(node)) return Array.isArray(node) ? Promise.all(node.map(resolveHydrate)) : node;
  const element = node as ReactElement<{ children?: ReactNode }>;
  if (element.type === Hydrate) return Hydrate(element.props as Parameters<typeof Hydrate>[0]);
  if (element.props.children === undefined) return element;
  return { ...element, props: { ...element.props, children: await resolveHydrate(element.props.children) } } as ReactElement;
}

/** The browser from here on: happy-dom's globals, then React's client. */
export async function openBrowser() {
  const { Window } = await import('happy-dom');
  const window = new Window({ url: 'http://localhost/' });
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
    Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
  }
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const { act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  return { act, createRoot, settle: () => act(() => new Promise((resolve) => setTimeout(resolve, 20))) };
}
