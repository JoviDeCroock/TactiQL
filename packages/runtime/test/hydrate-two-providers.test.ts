/**
 * Two urql Providers on one page (two clients of the same account and endpoint: a nested layout
 * with a client of its own, a widget), a `<Hydrate>` under each, both of the same server render.
 * Mounted at once, neither replaced the other: each boundary restores what was rendered under
 * it, also a later navigation's payload, and nothing says the account changed. A client that
 * replaces another in time (the successor rule) is in hydrate.test.ts.
 */
import { createRequest } from '@urql/core';
import { Window } from 'happy-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { connect, type CompiledDefinition } from '../src/client.ts';
import type { HydrationPayload, SentResult } from '../src/hydration.ts';
import { toDocument } from '../src/index.ts';
import { resetHydration } from '../src/testing.ts';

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
const { cacheExchange, fetchExchange } = await import('@urql/core');

const h = (type: unknown, props?: object | null, ...children: unknown[]) =>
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
const viewer = definition('TwoViewerQuery', 'viewer');
const friend = definition('TwoFriendQuery', 'friend');
const other = definition('TwoOtherQuery', 'other');
const keyOf = (def: CompiledDefinition) => String(createRequest(toDocument(def.artifact), {}).key);
const config = { url: 'http://localhost/graphql-two' };
const user = (name: string) => ({ __typename: 'User', id: name, name });
type Request = { id: string; startedAt: number };
function payload(results: Record<string, unknown>, request: Request): HydrationPayload {
  const sentAt = Date.now();
  const sent: Record<string, SentResult> = {};
  for (const [key, data] of Object.entries(results)) sent[key] = { data: JSON.stringify(data), at: sentAt };
  return { results: sent, sentAt, config, request };
}
const client = (name: string, requests: string[]) =>
  connect({
    ...config,
    preferGetMethod: false,
    exchanges: [cacheExchange, fetchExchange],
    fetch: async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { operationName: string };
      requests.push(`${name}:${body.operationName}`);
      return Response.json({ data: { viewer: user('asked'), friend: user('asked'), other: user('asked') } });
    },
  }).client;
const Viewer = () => bindings.startQuery(viewer) as string;
const Friend = () => bindings.startQuery(friend) as string;
const Other = () => bindings.startQuery(other) as string;
/** What the render started has run: a restored payload renders at once, a refused one suspends and sends its request. */
const settle = () => act(async () => {});

it('each boundary restores the part of the server render that is under it; a later navigation is restored too, and nothing says the account changed', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const requests: string[] = [];
  const shell = client('shell', requests);
  const widget = client('widget', requests);
  const first: Request = { id: 'two-1', startedAt: Date.now() };
  const side = (of: unknown, sent: HydrationPayload, child: unknown, id: string) =>
    h(
      bindings.Provider,
      { value: of as never, key: id },
      h(HydrateClient, {
        ...sent,
        children: h(React.Suspense, { fallback: 'loading' }, h('p', { id }, child as never)),
      }),
    );
  const page = (left: HydrationPayload, right: HydrationPayload, rightChild: unknown = h(Friend)) =>
    h('main', null, side(shell, left, h(Viewer), 'left'), side(widget, right, rightChild, 'right'));
  const left = payload({ [keyOf(viewer)]: { viewer: user('viewer (server)') } }, first);
  const right = payload({ [keyOf(friend)]: { friend: user('friend (server)') } }, first);
  const container = document.createElement('div');
  const root = ReactDOM.createRoot(container as unknown as Element);
  try {
    await act(async () => root.render(page(left, right) as never));
    await settle();
    const atFirst = { shown: container.textContent, requests: [...requests] };
    // A navigation: the right side's next page, rendered by the server for the same visitor.
    const next: Request = { id: 'two-2', startedAt: Date.now() };
    await act(async () =>
      root.render(page(left, payload({ [keyOf(other)]: { other: user('other (server)') } }, next), h(Other)) as never),
    );
    await settle();
    const notes = warn.mock.calls
      .map((call) => String(call[0]))
      .filter((message) => message.includes('did not restore'));
    expect(atFirst).toEqual({ shown: 'viewer (server)friend (server)', requests: [] });
    expect({ shown: container.textContent, requests }).toEqual({
      shown: 'viewer (server)other (server)',
      requests: [],
    });
    expect(notes).toEqual([]);
  } finally {
    act(() => root.unmount());
    warn.mockRestore();
  }
});
