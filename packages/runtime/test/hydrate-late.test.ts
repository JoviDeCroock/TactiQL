/**
 * What reaches the browser after the page's client changed (another account, a sign-out):
 * a `<Hydrate>` payload of a navigation the last account started, a late chunk of the page's
 * HTML stream. Nothing in it shows it was rendered for the new client, so it is nobody's:
 * the readers ask their client, and its data is never written into the new client's cache.
 * A payload that names its session (`connect({ session })` on both sides) is that session's
 * client's. React, with and without StrictMode; the document cache and Graphcache.
 */
import { createRequest } from '@urql/core';
import { computed, effect, signal } from '@preact/signals-core';
import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connect, type CompiledDefinition } from '../src/client.ts';
import { tabId, type HydrationPayload, type SentResult } from '../src/hydration.ts';
import { toDocument } from '../src/index.ts';
import { connect as connectSignals } from '../src/signals.ts';
import { resetHydration } from '../src/testing.ts';
import { untilSteady } from '../../../vitest.shared.ts';

// Each test is a new page for <Hydrate> (see resetHydration).
afterEach(resetHydration);

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const React = await import('react');
const ReactDOM = await import('react-dom/client');
const bindings = await import('../src/react.ts');
const { HydrateClient } = await import('../src/hydrate-client.ts');

const createElement = (type: unknown, props?: object | null, ...children: unknown[]) =>
  (React.createElement as (...rest: unknown[]) => import('react').ReactElement)(type, props, ...children);
const act = (callback: () => unknown) => React.act(callback as never);

const definition = (name: string, field: string): CompiledDefinition => ({
  arity: 0,
  artifact: {
    kind: 'query',
    name,
    id: name,
    document: `query ${name} { ${field} { __typename id name } }`,
    typenames: ['User'],
  },
  variables: () => [{}, undefined],
  read: (data) => (data as Record<string, { name: string }>)[field]!.name,
});
const viewer = definition('LateViewerQuery', 'viewer');
const friend = definition('LateFriendQuery', 'friend');
const keyOf = (def: CompiledDefinition) => String(createRequest(toDocument(def.artifact), {}).key);
const config = { url: 'http://localhost/graphql-late' };
function Viewer() {
  return bindings.startQuery(viewer) as string;
}
function Friend() {
  return bindings.startQuery(friend) as string;
}

type Request = { id: string; startedAt: number };
function payload(results: Record<string, unknown>, request?: Request, session?: string): HydrationPayload {
  const sentAt = Date.now();
  const sentResults: Record<string, SentResult> = {};
  for (const [key, data] of Object.entries(results)) sentResults[key] = { data: JSON.stringify(data), at: sentAt };
  return { results: sentResults, sentAt, config, ...(request ? { request } : {}), ...(session ? { session } : {}) };
}
const user = (name: string) => ({ __typename: 'User', id: name, name });
const viewerFor = (name: string, request?: Request, session?: string) =>
  payload({ [keyOf(viewer)]: { viewer: user(name) } }, request, session);
const friendFor = (name: string, request?: Request, session?: string) =>
  payload({ [keyOf(friend)]: { friend: user(name) } }, request, session);
let requestIds = 0;
const requestNow = (): Request => ({ id: `late-request-${++requestIds}`, startedAt: Date.now() });

const caches = [
  ['document cache', async () => (await import('@urql/core')).cacheExchange],
  ['Graphcache', async () => (await import('../src/graphcache.ts')).normalizedCache()],
] as const;
type Cache = (typeof caches)[number][1];
/** A client of one account (`session`: what `connect({ session })` names): the server answers as it, each request counted. */
const account = async (name: string, cache: Cache, requests: string[], session?: string) => {
  const { fetchExchange } = await import('@urql/core');
  return connect({
    ...config,
    preferGetMethod: false,
    ...(session ? { session } : {}),
    exchanges: [await cache(), fetchExchange],
    fetch: async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { operationName: string };
      requests.push(`${name}:${body.operationName}`);
      return Response.json({ data: { viewer: user(name), friend: user(`${name}'s friend`) } });
    },
  }).client;
};
// Work an async act scope queues runs when the scope ends: each look lets React work first.
const turn = () => act(async () => new Promise((resolve) => setTimeout(resolve, 2)));
/** Looks until `check` passes however long a loaded machine takes, then checks again after a quiet 50 ms (untilSteady). */
const steady = (check: () => void) =>
  untilSteady(check, {
    turn,
    timeout: 5_000,
    quiet: () => act(async () => new Promise((resolve) => setTimeout(resolve, 50))),
  });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const pushScript = (entry: {
  sentAt: number;
  request: Request;
  results: Record<string, SentResult>;
  session?: string;
}) =>
  ((globalThis as Record<symbol, unknown[] | undefined>)[Symbol.for('tactiql.streamed')] ??= []).push({
    tab: tabId(config),
    arrived: Date.now(),
    ...entry,
  });

const modes = [
  ['', false],
  [', StrictMode', true],
] as const;
/** Every root a test mounted: unmounted after it, also when it failed (a mounted boundary of another client makes the next one a successor). */
const roots: import('react-dom/client').Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  // What a test's scripts left for the tab (each test's HTML pass is another page).
  ((globalThis as Record<symbol, unknown[] | undefined>)[Symbol.for('tactiql.streamed')] ??= []).length = 0;
});

describe.each(caches)('what arrives after the switch: %s', (name, cache) => {
  describe.each(modes)('%s', (mode, strict) => {
    const wrap = (tree: unknown) => (strict ? createElement(React.StrictMode, null, tree) : tree);
    const pageOf = (sent: HydrationPayload, children: unknown = createElement(Viewer)) =>
      createElement(HydrateClient, {
        ...sent,
        children: createElement(React.Suspense, { fallback: 'loading' }, children as never),
      });
    const app = (client: unknown, page: unknown) =>
      wrap(
        client
          ? createElement(bindings.Provider, { value: client as never }, page)
          : createElement('p', null, 'Signed out'),
      );
    const mount = async (tree: unknown) => {
      const container = document.createElement('div');
      const root = ReactDOM.createRoot(container as unknown as Element);
      roots.push(root);
      await act(async () => root.render(tree as never));
      return { container, root, show: (next: unknown) => act(async () => root.render(next as never)) };
    };

    it(`a navigation the first account started arrives after the second signed in: nobody's, the second's client asks${mode}`, async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const requests: string[] = [];
        const alice = await account('Alice', cache, requests);
        const bob = await account('Bob', cache, requests);
        const first = pageOf(viewerFor('Alice (server)'));
        const { container, root, show } = await mount(app(alice, first));
        expect(container.textContent).toBe('Alice (server)');
        // Alice clicks a link: the server starts rendering the next page for her. Bob signs in meanwhile.
        const startedAt = Date.now();
        await sleep(60);
        await show(app(bob, first));
        await steady(() =>
          expect({ shown: container.textContent, requests }).toEqual({
            shown: 'Bob',
            requests: ['Bob:LateViewerQuery'],
          }),
        );
        // The page Alice asked for arrives now.
        await show(
          app(
            bob,
            pageOf(
              friendFor('Alice friend (server)', { id: `nav-${name}-${strict}`, startedAt }),
              createElement(Friend),
            ),
          ),
        );
        await steady(() =>
          expect({ shown: container.textContent, requests }).toEqual({
            shown: "Bob's friend",
            requests: ['Bob:LateViewerQuery', 'Bob:LateFriendQuery'],
          }),
        );
        // Development: one note, saying why.
        const notes = warn.mock.calls
          .map((call) => String(call[0]))
          .filter((message) => message.includes('did not restore'));
        expect(notes).toHaveLength(1);
        expect(notes[0]).toMatch(
          /first arrived after the page's client changed.*connect\(\{ url, session: sessionId \}\) for the api the server renders with and for the browser's client/s,
        );
        act(() => root.unmount());
      } finally {
        warn.mockRestore();
      }
    });

    it(`the same query on the next page: the late payload does not replace what the second account fetched itself${mode}`, async () => {
      const requests: string[] = [];
      const alice = await account('Alice', cache, requests);
      const bob = await account('Bob', cache, requests);
      const first = pageOf(viewerFor('Alice (server)'));
      const { container, root, show } = await mount(app(alice, first));
      const late = viewerFor('Alice (server, next page)', requestNow());
      await sleep(5);
      await show(app(bob, first));
      await steady(() =>
        expect({ shown: container.textContent, requests }).toEqual({ shown: 'Bob', requests: ['Bob:LateViewerQuery'] }),
      );
      await show(app(bob, pageOf(late)));
      await steady(() =>
        expect({ shown: container.textContent, requests }).toEqual({ shown: 'Bob', requests: ['Bob:LateViewerQuery'] }),
      );
      act(() => root.unmount());
    });

    const streamingTree = (sent: HydrationPayload) => (client: unknown, open: boolean) =>
      wrap(
        createElement(
          bindings.Provider,
          { value: client as never },
          createElement(HydrateClient, {
            ...sent,
            children: open ? createElement(React.Suspense, { fallback: 'loading' }, createElement(Viewer)) : 'closed',
          }),
        ),
      );

    it(`a late Suspense chunk of the first account's page, whose script runs after the switch, is the first account's${mode}`, async () => {
      const requests: string[] = [];
      const alice = await account('Alice', cache, requests);
      const bob = await account('Bob', cache, requests);
      const now = Date.now();
      const request = { id: `late-chunk-${name}-${strict}`, startedAt: now - 5 };
      const tree = streamingTree({ results: {}, sentAt: now, request, config });
      const { container, root, show } = await mount(tree(alice, false));
      await show(tree(bob, false));
      pushScript({
        sentAt: now + 1,
        request,
        results: { [keyOf(viewer)]: { data: JSON.stringify({ viewer: user('Alice (server)') }), at: now } },
      });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        await show(tree(bob, true));
        await steady(() =>
          expect(
            warn.mock.calls.map((call) => String(call[0])).filter((message) => message.includes('did not restore')),
          ).toEqual([
            expect.stringContaining("what the HTML pass streamed was rendered for the page's client before it changed"),
          ]),
        );
      } finally {
        warn.mockRestore();
      }
      expect({ shown: container.textContent, requests }).toEqual({ shown: 'Bob', requests: ['Bob:LateViewerQuery'] });
      // Back to Alice: the chunk of her page is hers.
      await show(tree(alice, true));
      await steady(() =>
        expect({ shown: container.textContent, requests }).toEqual({
          shown: 'Alice (server)',
          requests: ['Bob:LateViewerQuery'],
        }),
      );
      act(() => root.unmount());
    });

    it(`a script that ran while the first account was signed in, after the boundary's last render under it${mode}`, async () => {
      const requests: string[] = [];
      const alice = await account('Alice', cache, requests);
      const bob = await account('Bob', cache, requests);
      const now = Date.now();
      const request = { id: `chunk-before-switch-${name}-${strict}`, startedAt: now - 5 };
      const tree = streamingTree({ results: {}, sentAt: now, request, config });
      const { container, root, show } = await mount(tree(alice, false));
      pushScript({
        sentAt: now + 1,
        request,
        results: { [keyOf(viewer)]: { data: JSON.stringify({ viewer: user('Alice (server)') }), at: now } },
      });
      await sleep(5);
      await show(tree(bob, true));
      await steady(() =>
        expect({ shown: container.textContent, requests }).toEqual({ shown: 'Bob', requests: ['Bob:LateViewerQuery'] }),
      );
      act(() => root.unmount());
    });

    it(`A, then B, then A again while a payload of the first A session is on its way: refused, A asks${mode}`, async () => {
      // Its request began under the first A session, but nothing in it says so: it could as well
      // be one B started. Only a session marker (below) tells, so without one it is nobody's.
      const requests: string[] = [];
      const alice = await account('Alice', cache, requests);
      const bob = await account('Bob', cache, requests);
      const first = pageOf(viewerFor('Alice (server)'));
      const { container, root, show } = await mount(app(alice, first));
      const late = friendFor('Alice friend (server)', requestNow());
      await show(app(bob, first));
      await steady(() =>
        expect({ shown: container.textContent, requests }).toEqual({ shown: 'Bob', requests: ['Bob:LateViewerQuery'] }),
      );
      await show(app(alice, first));
      await steady(() =>
        expect({ shown: container.textContent, requests }).toEqual({
          shown: 'Alice (server)',
          requests: ['Bob:LateViewerQuery'],
        }),
      );
      await show(app(alice, pageOf(late, createElement(Friend))));
      await steady(() =>
        expect({ shown: container.textContent, requests }).toEqual({
          shown: "Alice's friend",
          requests: ['Bob:LateViewerQuery', 'Alice:LateFriendQuery'],
        }),
      );
      act(() => root.unmount());
    });

    it(`connect(signal): signed out in between (every boundary unmounted), the next account still refuses the last one's late payload${mode}`, async () => {
      const requests: string[] = [];
      const alice = await account('Alice', cache, requests);
      const bob = await account('Bob', cache, requests);
      const session = signal<import('@urql/core').Client | null>(alice);
      connectSignals(session);
      const first = pageOf(viewerFor('Alice (server)'));
      const { container, root, show } = await mount(app(session.value, first));
      const late = friendFor('Alice friend (server)', requestNow());
      session.value = null;
      await show(app(session.value, first));
      expect(container.textContent).toBe('Signed out');
      session.value = bob;
      await show(app(session.value, pageOf(late, createElement(Friend))));
      await steady(() =>
        expect({ shown: container.textContent, requests }).toEqual({
          shown: "Bob's friend",
          requests: ['Bob:LateFriendQuery'],
        }),
      );
      session.value = null;
      act(() => root.unmount());
    });

    describe('connect({ session }): a payload names the session it was rendered for', () => {
      it(`its session's client restores it after a switch, another session's refuses it, also as the first client${mode}`, async () => {
        const requests: string[] = [];
        const alice = await account('Alice', cache, requests, `alice-${name}-${strict}`);
        const bob = await account('Bob', cache, requests, `bob-${name}-${strict}`);
        // The first client of the page, given a payload of another session: refused.
        const { container, root, show } = await mount(
          app(alice, pageOf(viewerFor('Bob (server)', requestNow(), `bob-${name}-${strict}`))),
        );
        await steady(() =>
          expect({ shown: container.textContent, requests }).toEqual({
            shown: 'Alice',
            requests: ['Alice:LateViewerQuery'],
          }),
        );
        const lateForAlice = friendFor('Alice friend (server)', requestNow(), `alice-${name}-${strict}`);
        await show(app(bob, pageOf(viewerFor('Bob (server)', requestNow(), `bob-${name}-${strict}`))));
        // A navigation Bob made: his, restored without a request.
        await steady(() =>
          expect({ shown: container.textContent, requests }).toEqual({
            shown: 'Bob (server)',
            requests: ['Alice:LateViewerQuery'],
          }),
        );
        // Alice's late page under Bob: refused, Bob asks.
        await show(app(bob, pageOf(lateForAlice, createElement(Friend))));
        await steady(() =>
          expect({ shown: container.textContent, requests }).toEqual({
            shown: "Bob's friend",
            requests: ['Alice:LateViewerQuery', 'Bob:LateFriendQuery'],
          }),
        );
        // Back to Alice: the same payload, which names her session, is hers.
        await show(app(alice, pageOf(lateForAlice, createElement(Friend))));
        await steady(() =>
          expect({ shown: container.textContent, requests }).toEqual({
            shown: 'Alice friend (server)',
            requests: ['Alice:LateViewerQuery', 'Bob:LateFriendQuery'],
          }),
        );
        act(() => root.unmount());
      });

      it(`a late chunk that names the new client's session is its own${mode}`, async () => {
        const requests: string[] = [];
        const alice = await account('Alice', cache, requests, `alice-chunk-${name}-${strict}`);
        const bob = await account('Bob', cache, requests, `bob-chunk-${name}-${strict}`);
        const now = Date.now();
        const request = { id: `bob-chunk-${name}-${strict}`, startedAt: now - 5 };
        const tree = streamingTree({
          results: {},
          sentAt: now,
          request,
          config,
          session: `bob-chunk-${name}-${strict}`,
        });
        const { container, root, show } = await mount(tree(alice, false));
        await show(tree(bob, false));
        pushScript({
          sentAt: now + 1,
          request,
          session: `bob-chunk-${name}-${strict}`,
          results: { [keyOf(viewer)]: { data: JSON.stringify({ viewer: user('Bob (server)') }), at: now } },
        });
        await show(tree(bob, true));
        await steady(() =>
          expect({ shown: container.textContent, requests }).toEqual({ shown: 'Bob (server)', requests: [] }),
        );
        act(() => root.unmount());
      });
    });
  });
});

describe("the guide's session (Sign-in and sign-out) under <Hydrate>", () => {
  const fetch = async () => Response.json({ data: { viewer: user('Alice') } });
  const show = async (tree: unknown) => {
    const container = document.createElement('div');
    const errors: string[] = [];
    const root = ReactDOM.createRoot(
      container as unknown as Element,
      { onUncaughtError: (error: unknown) => void errors.push(String((error as Error).message)) } as never,
    );
    roots.push(root);
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await Promise.resolve(act(async () => root.render(tree as never))).catch(
        (error: Error) => void errors.push(error.message),
      );
    } finally {
      quiet.mockRestore();
    }
    return { container, errors };
  };
  const page = (client: unknown, sent: HydrationPayload) =>
    createElement(
      React.StrictMode,
      null,
      createElement(
        bindings.Provider,
        { value: client as never },
        createElement(HydrateClient, {
          ...sent,
          children: createElement(React.Suspense, { fallback: 'loading' }, createElement(Viewer)),
        }),
      ),
    );

  it('a client per token made by connect(options).client: the page shows what the server sent, the live query of the session reads it, nothing asked', async () => {
    const requests: string[] = [];
    const token = signal<string | null>('alice');
    const session = computed(() =>
      token.value
        ? connect({ ...config, preferGetMethod: false, fetch: async () => (requests.push('Alice'), fetch()) }).client
        : null,
    );
    const api = connectSignals(session);
    const me = api.live(viewer);
    const { container, errors } = await show(page(session.value, viewerFor('Alice (server)')));
    const seen: string[] = [];
    const stop = effect(() => void seen.push(String(me.data.value ?? 'nothing')));
    await steady(() =>
      expect({ shown: container.textContent, me: seen.at(-1), errors, requests }).toEqual({
        shown: 'Alice (server)',
        me: 'Alice (server)',
        errors: [],
        requests: [],
      }),
    );
    stop();
    token.value = null;
  });

  it('a urql new Client per token cannot take it: the page throws, naming connect({ url, ... }).client', async () => {
    const { Client, cacheExchange, fetchExchange } = await import('@urql/core');
    const token = signal<string | null>('alice');
    const session = computed(() =>
      token.value
        ? new Client({ ...config, exchanges: [cacheExchange, fetchExchange], fetch, preferGetMethod: false })
        : null,
    );
    connectSignals(session);
    const { errors } = await show(page(session.value, viewerFor('Alice (server)')));
    expect(errors).toEqual([expect.stringContaining('Make that client with connect({ url, ... }).client')]);
    token.value = null;
  });
});

/**
 * A switch nobody announced: the app swaps its urql Provider's client (another account) on a
 * route without `<Hydrate>`, with no `connect(signal)` and no `connect({ session })`. The tab
 * remembers the client of its last boundary after it unmounted: a boundary that mounts later
 * under another client has a client that replaced it, and what nothing shows was rendered for
 * that client is nobody's (its readers ask). Each test is one order of events.
 */
describe.each(caches)('a Provider switch on a route without <Hydrate>: %s', (name, cache) => {
  describe.each(modes)('%s', (mode, strict) => {
    const wrap = (tree: unknown) => (strict ? createElement(React.StrictMode, null, tree) : tree);
    const pageOf = (sent: HydrationPayload, children: unknown = createElement(Viewer)) =>
      createElement(HydrateClient, {
        ...sent,
        children: createElement(React.Suspense, { fallback: 'loading' }, children as never),
      });
    const noBoundary = createElement('p', null, 'A route without <Hydrate>');
    const app = (client: unknown, page: unknown) =>
      wrap(createElement(bindings.Provider, { value: client as never }, page));
    const mount = async (tree: unknown) => {
      const container = document.createElement('div');
      const root = ReactDOM.createRoot(container as unknown as Element);
      roots.push(root);
      await act(async () => root.render(tree as never));
      return { container, root, show: (next: unknown) => act(async () => root.render(next as never)) };
    };
    const quiet = () => vi.spyOn(console, 'warn').mockImplementation(() => {});
    const notes = (warn: ReturnType<typeof quiet>) =>
      warn.mock.calls.map((call) => String(call[0])).filter((message) => message.includes('did not restore'));

    it(`A's page → a route without one → B's client → a route A's session prefetched: nothing of A's restored, B asks${mode}`, async () => {
      const warn = quiet();
      try {
        const requests: string[] = [];
        const alice = await account('Alice', cache, requests);
        const bob = await account('Bob', cache, requests);
        const { container, show } = await mount(app(alice, pageOf(viewerFor('Alice (server)'))));
        expect(container.textContent).toBe('Alice (server)');
        // The router prefetches the friend page while Alice is signed in.
        const prefetched = pageOf(friendFor('Alice friend (server)', requestNow()), createElement(Friend));
        await show(app(alice, noBoundary));
        await show(app(bob, noBoundary));
        await show(app(bob, prefetched));
        await steady(() =>
          expect({ shown: container.textContent, requests }).toEqual({
            shown: "Bob's friend",
            requests: ['Bob:LateFriendQuery'],
          }),
        );
        // Back to the first page as it was kept: Alice's, restored into her client before.
        await show(app(bob, pageOf(viewerFor('Alice (server)'))));
        await steady(() => {
          expect({ shown: container.textContent, requests }).toEqual({
            shown: 'Bob',
            requests: ['Bob:LateFriendQuery', 'Bob:LateViewerQuery'],
          });
          expect(notes(warn)).toEqual([
            expect.stringMatching(
              /first arrived after the page's client changed.*connect\(\{ url, session: sessionId \}\) for the api the server renders with and for the browser's client/s,
            ),
          ]);
        });
      } finally {
        warn.mockRestore();
      }
    });

    it(`the same with a payload that arrives after the swap (a navigation A started): nobody's, B asks${mode}`, async () => {
      const warn = quiet();
      try {
        const requests: string[] = [];
        const alice = await account('Alice', cache, requests);
        const bob = await account('Bob', cache, requests);
        const { container, show } = await mount(app(alice, pageOf(viewerFor('Alice (server)'))));
        const started = requestNow();
        await show(app(alice, noBoundary));
        await show(app(bob, noBoundary));
        // The page Alice's click asked for arrives now.
        await show(app(bob, pageOf(friendFor('Alice friend (server)', started), createElement(Friend))));
        await steady(() =>
          expect({ shown: container.textContent, requests }).toEqual({
            shown: "Bob's friend",
            requests: ['Bob:LateFriendQuery'],
          }),
        );
      } finally {
        warn.mockRestore();
      }
    });

    it(`with connect({ session }) on both sides: B's own payloads are restored, A's are not, nothing asked twice${mode}`, async () => {
      const warn = quiet();
      try {
        const requests: string[] = [];
        const alice = await account('Alice', cache, requests, 'session-a');
        const bob = await account('Bob', cache, requests, 'session-b');
        const { container, show } = await mount(
          app(alice, pageOf(viewerFor('Alice (server)', requestNow(), 'session-a'))),
        );
        expect(container.textContent).toBe('Alice (server)');
        const prefetched = pageOf(friendFor('Alice friend (server)', requestNow(), 'session-a'), createElement(Friend));
        await show(app(alice, noBoundary));
        await show(app(bob, noBoundary));
        await show(app(bob, prefetched));
        await steady(() =>
          expect({ shown: container.textContent, requests }).toEqual({
            shown: "Bob's friend",
            requests: ['Bob:LateFriendQuery'],
          }),
        );
        // Bob's own page, rendered for his session after the swap: restored.
        await show(app(bob, pageOf(viewerFor('Bob (server)', requestNow(), 'session-b'))));
        await steady(() => {
          expect({ shown: container.textContent, requests }).toEqual({
            shown: 'Bob (server)',
            requests: ['Bob:LateFriendQuery'],
          });
          expect(notes(warn)).toEqual([expect.stringContaining('it names another session')]);
        });
      } finally {
        warn.mockRestore();
      }
    });

    it(`the first boundary of a tab is no successor: a first load (or a reload) restores, nothing asked${mode}`, async () => {
      const requests: string[] = [];
      const alice = await account('Alice', cache, requests);
      const { container } = await mount(app(alice, pageOf(viewerFor('Alice (server)'))));
      await steady(() =>
        expect({ shown: container.textContent, requests }).toEqual({ shown: 'Alice (server)', requests: [] }),
      );
    });

    it(`the same client's boundary again after a route without one (a back-forward cache restore keeps the client): restored, nothing asked${mode}`, async () => {
      const requests: string[] = [];
      const alice = await account('Alice', cache, requests);
      const { container, show } = await mount(app(alice, pageOf(viewerFor('Alice (server)'))));
      await show(app(alice, noBoundary));
      await show(app(alice, pageOf(friendFor('Alice friend (server)', requestNow()), createElement(Friend))));
      await steady(() =>
        expect({ shown: container.textContent, requests }).toEqual({ shown: 'Alice friend (server)', requests: [] }),
      );
    });

    it(`a Provider client made again for the same account (a layout that remounts; hot reload that runs the module again): a switch, its readers ask${mode}`, async () => {
      const warn = quiet();
      try {
        const requests: string[] = [];
        const alice = await account('Alice', cache, requests);
        const { container, show } = await mount(app(alice, pageOf(viewerFor('Alice (server)'))));
        await show(app(alice, noBoundary));
        const again = await account('Alice', cache, requests);
        await show(app(again, pageOf(friendFor('Alice friend (server)', requestNow()), createElement(Friend))));
        // Nothing tells this client from another account's: what names no session is nobody's.
        await steady(() => {
          expect({ shown: container.textContent, requests }).toEqual({
            shown: "Alice's friend",
            requests: ['Alice:LateFriendQuery'],
          });
          expect(notes(warn)).toHaveLength(1);
        });
      } finally {
        warn.mockRestore();
      }
    });

    it(`the development note: once per tab across switches, and nothing in production${mode}`, async () => {
      const warn = quiet();
      const environment = process.env.NODE_ENV;
      try {
        const requests: string[] = [];
        const [a, b, c, d] = await Promise.all(['A', 'B', 'C', 'D'].map((who) => account(who, cache, requests)));
        const { show } = await mount(app(a, pageOf(viewerFor('A (server)'))));
        for (const [who, next] of [
          ['B', b],
          ['C', c],
        ] as const) {
          await show(app(next, noBoundary));
          await show(app(next, pageOf(friendFor('late (server)', requestNow()), createElement(Friend))));
          // Refused (it was not rendered for this client): the client asks.
          await steady(() => expect(requests).toContain(`${who}:LateFriendQuery`));
        }
        expect(notes(warn)).toHaveLength(1);
        resetHydration();
        process.env.NODE_ENV = 'production';
        await show(app(a, pageOf(viewerFor('A (server)'))));
        await show(app(d, noBoundary));
        await show(app(d, pageOf(friendFor('late (server)', requestNow()), createElement(Friend))));
        await steady(() => {
          expect(notes(warn)).toHaveLength(1);
          expect(requests).toContain('D:LateFriendQuery');
        });
      } finally {
        process.env.NODE_ENV = environment;
        warn.mockRestore();
      }
    });

    for (const order of ['runs before', 'runs after'] as const) {
      it(`a streamed script (it removes its element once it ran) that ${order} the successor is named: not the successor's${mode}`, async () => {
        const requests: string[] = [];
        const alice = await account('Alice', cache, requests);
        const bob = await account('Bob', cache, requests);
        const now = Date.now();
        const request = { id: `unseen-${order}-${name}-${strict}`, startedAt: now - 5 };
        const { container, show } = await mount(
          app(alice, pageOf({ results: {}, sentAt: now, request, config }, 'closed')),
        );
        await show(app(alice, noBoundary));
        await show(app(bob, noBoundary));
        const script = () =>
          pushScript({
            sentAt: now + 1,
            request: { id: `${request.id}-other`, startedAt: now },
            results: { [keyOf(viewer)]: { data: JSON.stringify({ viewer: user('Alice (server)') }), at: now } },
          });
        if (order === 'runs before') script();
        await show(app(bob, pageOf({ results: {}, sentAt: now, config }, 'closed')));
        if (order === 'runs after') script();
        await show(app(bob, pageOf({ results: {}, sentAt: now, config })));
        await steady(() =>
          expect({ shown: container.textContent, requests }).toEqual({
            shown: 'Bob',
            requests: ['Bob:LateViewerQuery'],
          }),
        );
      });
    }
  });
});
