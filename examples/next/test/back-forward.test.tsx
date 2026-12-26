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
import type { ReactElement, ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import TodoPage from '../src/app/todos/[id]/page';
import { connect } from '../src/graphql';
import { mockClient } from '../src/graphql.testing';
import { asked, fixture, openBrowser, resolveHydrate } from './accounts';

const api = connect(mockClient(fixture('alice', 'Alice')));
vi.mock('../src/api', () => ({ getApi: () => api }));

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
  const { act, createRoot, settle } = await openBrowser();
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
