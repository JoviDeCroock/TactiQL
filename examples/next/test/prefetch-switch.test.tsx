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
import type { ReactElement, ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import TodoPage from '../src/app/todos/[id]/page';
import { connect } from '../src/graphql';
import { mockClient } from '../src/graphql.testing';
import { asked, fixture, openBrowser, resolveHydrate } from './accounts';

/** The api the server renders with: each account's, with its session's opaque id. */
let api = connect(mockClient(fixture('alice', 'Alice'), { session: 'session-alice' }));
vi.mock('../src/api', () => ({ getApi: () => api }));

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
  const { act, createRoot, settle } = await openBrowser();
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
