/**
 * A route the router prefetched for one account and first shows after another signed in
 * (everything unmounted in between: a sign-out page). Nothing in the browser saw it under the
 * first account, so only the payload can say whose it is: with `connect({ session })` on the
 * server and in the browser, it names the session it was rendered for, and the next account's
 * client refuses it and asks. A page prefetched for the next account is restored as usual.
 *
 * One process plays server and browser: the pages are rendered first (no DOM yet, so
 * <Hydrate> takes what the api fetched, as on a server), then the browser shows them.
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

/** The api the server renders with: each account's, with its session's opaque id. */
let api = connect(mockClient(fixture('alice', 'Alice'), { session: 'session-alice' }));
vi.mock('../src/api', () => ({ getApi: () => api }));

/** The page's `<Hydrate>` as React Server Components resolve it: the boundary with the payload. */
async function resolveHydrate(node: ReactNode): Promise<ReactNode> {
  if (!isValidElement(node)) return Array.isArray(node) ? Promise.all(node.map(resolveHydrate)) : node;
  const element = node as ReactElement<{ children?: ReactNode }>;
  if (element.type === Hydrate) return Hydrate(element.props as Parameters<typeof Hydrate>[0]);
  if (element.props.children === undefined) return element;
  return { ...element, props: { ...element.props, children: await resolveHydrate(element.props.children) } } as ReactElement;
}

/** The todo page's `<Hydrate>` boundary as the server renders it now. */
async function prefetch(): Promise<ReactNode> {
  const rendered = await TodoPage({ params: Promise.resolve({ id: 't1' }) });
  // Outside React Server Components <Hydrate> sends what is in when it renders: the preload of the comments first.
  await new Promise((resolve) => setTimeout(resolve));
  return resolveHydrate((rendered as ReactElement<{ children: ReactNode[] }>).props.children[0]);
}

it('a route prefetched for one account, shown after another signed in, names its session: refused, the new account asks; its own prefetch is restored', async () => {
  // The router prefetches the todo page for Alice, then (after the switch) for Bob.
  const forAlice = await prefetch();
  api = connect(mockClient(fixture('bob', 'Bob'), { session: 'session-bob' }));
  const forBob = await prefetch();
  asked.length = 0;

  // The browser.
  const { Window } = await import('happy-dom');
  const window = new Window({ url: 'http://localhost/' });
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
    Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
  }
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const { act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  const alice = mockClient(fixture('alice', 'Alice'), { session: 'session-alice' });
  const bob = mockClient(fixture('bob', 'Bob'), { session: 'session-bob' });
  const app = (client: ReturnType<typeof mockClient>, route: ReactNode) => <Provider value={client}>{route}</Provider>;
  const container = document.createElement('div');
  const root = createRoot(container);
  const text = (selector: string) => container.querySelector(selector)?.textContent;
  const shown = async () => {
    for (let i = 0; i < 20 && !container.querySelector('#comments'); i++) await settle();
    return { status: text('#status'), comments: text('#comments') };
  };

  // Alice is on another page; she signs out, Bob signs in; the router shows what it prefetched for Alice.
  await act(async () => root.render(app(alice, <p>Another page</p>)));
  await act(async () => root.render(<p>Signed out</p>));
  await act(async () => root.render(app(bob, <p>Another page</p>)));
  await act(async () => root.render(app(bob, forAlice)));
  expect(await shown()).toEqual({ status: 'DONE', comments: "Bob's note (Bob)" });
  expect([...new Set(asked)].sort()).toEqual(['bob comments 5', 'bob todo t1']);

  // Bob's own prefetch of the page, in a fresh tree: restored, nothing asked.
  await act(async () => root.unmount());
  asked.length = 0;
  const next = createRoot(container);
  const fresh = mockClient(fixture('bob', 'Bob'), { session: 'session-bob' });
  await act(async () => next.render(app(fresh, forBob)));
  expect(await shown()).toEqual({ status: 'DONE', comments: "Bob's note (Bob)" });
  expect(asked).toEqual([]);
  await act(async () => next.unmount());
});
