/**
 * Back and forward after the account changed: the router shows a route again from what it
 * kept (the page's element, with the payload <Hydrate> sent for the account that loaded it).
 * Its client components run on the client the app has now, and what was sent for the first
 * account is not restored into it: they ask the next account's client.
 *
 * One process plays server and browser: the page is rendered for Alice first (no DOM yet,
 * so <Hydrate> takes what her api fetched, as on a server), then the browser shows it.
 */
import { Provider } from '@tactiql/runtime/react';
import { Hydrate } from '@tactiql/runtime/react';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import TodoPage from '../src/app/todos/[id]/page';
import { connect } from '../src/graphql';
import { mockClient, type ClientFixture } from '../src/graphql.testing';

/** What each account's fixture was asked: `alice todo t1`, `bob comments 5`. */
const asked: string[] = [];
const fixture = (account: string, name: string) => ({
  query: {
    todo: ({ id }) => (asked.push(`${account} todo ${id}`), {
      id, text: 'Write tests', status: account === 'alice' ? 'OPEN' : 'DONE',
      author: { id: 'u1', name: 'Ada', avatar: ({ size }) => `/ada-${size}.png` },
      comments: ({ first }) => (asked.push(`${account} comments ${first}`), [{ id: `c-${account}`, body: `${name}'s note`, author: { id: account, name, avatar: ({ size }) => `/${account}-${size}.png` } }]),
    }),
    todos: [],
  },
}) satisfies ClientFixture;

let api = connect(mockClient(fixture('alice', 'Alice')));
vi.mock('../src/api', () => ({ getApi: () => api }));

/** The page's `<Hydrate>` as React Server Components resolve it: the boundary with the payload. */
async function resolveHydrate(node: ReactNode): Promise<ReactNode> {
  if (!isValidElement(node)) return Array.isArray(node) ? Promise.all(node.map(resolveHydrate)) : node;
  const element = node as ReactElement<{ children?: ReactNode }>;
  if (element.type === Hydrate) return Hydrate(element.props as Parameters<typeof Hydrate>[0]);
  if (element.props.children === undefined) return element;
  return { ...element, props: { ...element.props, children: await resolveHydrate(element.props.children) } } as ReactElement;
}

it('a route shown again from what the router kept, after another account signed in, asks the new account and shows none of the first', async () => {
  // The server renders the todo page for Alice.
  const rendered = await TodoPage({ params: Promise.resolve({ id: 't1' }) });
  // Outside React Server Components <Hydrate> sends what is in when it renders: the preload of the comments first.
  await new Promise((resolve) => setTimeout(resolve));
  // The page's <Hydrate> boundary and what it holds (OpenTodos, a server component beside it, is not this test's).
  const page = await resolveHydrate((rendered as ReactElement<{ children: ReactNode[] }>).props.children[0]);
  // The page's todo, and the preload of its comments (which reaches them through the todo).
  expect(asked).toEqual(['alice todo t1', 'alice todo t1', 'alice comments 5']);
  asked.length = 0;

  // The browser.
  const { Window } = await import('happy-dom');
  const window = new Window({ url: 'http://localhost/todos/t1' });
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
    Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
  }
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const { act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  const alice = mockClient(fixture('alice', 'Alice'));
  const bob = mockClient(fixture('bob', 'Bob'));
  const app = (client: ReturnType<typeof mockClient>, route: ReactNode) => <Provider value={client}>{route}</Provider>;
  const container = document.createElement('div');
  const root = createRoot(container);
  const text = (selector: string) => container.querySelector(selector)?.textContent;

  await act(async () => root.render(app(alice, page)));
  await settle();
  expect({ status: text('#status'), comments: text('#comments') }).toEqual({ status: 'OPEN', comments: "Alice's note (Alice)" });
  expect(asked).toEqual([]);

  // Another route; Alice signs out and Bob signs in; back: the router shows the kept page.
  await act(async () => root.render(app(alice, <p>Another page</p>)));
  await act(async () => root.render(<p>Signed out</p>));
  await act(async () => root.render(app(bob, <p>Another page</p>)));
  await act(async () => root.render(app(bob, page)));
  for (let i = 0; i < 20 && !container.querySelector('#comments'); i++) await settle();
  expect({ status: text('#status'), comments: text('#comments') }).toEqual({ status: 'DONE', comments: "Bob's note (Bob)" });
  expect([...new Set(asked)].sort()).toEqual(['bob comments 5', 'bob todo t1']);
  await act(async () => root.unmount());
});
