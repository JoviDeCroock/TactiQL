/**
 * A browser client whose token is refreshed without changing account: urql's auth exchange
 * in the one client, made by `connect(options)` (its `exchanges`). The refresh keeps the
 * client, so nothing is dropped: data on screen stays, the cache answers, and a request
 * the API refused with 401 is sent again with the new token. `connect(signal)` would treat
 * a new client as a new account (everything dropped); a session's signal that keeps its
 * client across a refresh drops nothing either.
 */
import { signal } from '@preact/signals-core';
import { cacheExchange, fetchExchange } from '@urql/core';
import { authExchange } from '@urql/exchange-auth';
import { describe, expect, it } from 'vitest';
import { connect as connectCore, type CompiledDefinition, type WatchState } from '../src/client.ts';
import { connect } from '../src/signals.ts';
import { installApiCalls } from '../src/api-calls.ts';

// Not compiled: it installs what runs `api.watch()` as compiled code does where it calls it.
installApiCalls();

const viewer: CompiledDefinition = {
  arity: 0,
  artifact: {
    kind: 'query',
    name: 'Me_viewerQuery',
    id: 'viewer',
    document: 'query Me_viewerQuery { viewer { __typename id name } }',
    typenames: ['User'],
  },
  variables: () => [{}, undefined],
  read: (data) => (data as { viewer: { name: string } }).viewer,
};

/** An API that takes one token at a time (`valid`), answering 401 to any other. */
function api401() {
  const state = { valid: 'tok-1', sent: [] as string[] };
  const fetch = async (_url: unknown, init?: RequestInit): Promise<Response> => {
    const authorization = new Headers(init?.headers).get('authorization') ?? '';
    state.sent.push(authorization);
    if (authorization !== `Bearer ${state.valid}`)
      return new Response(JSON.stringify({ errors: [{ message: 'Session expired' }] }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    return Response.json({ data: { viewer: { __typename: 'User', id: 'u1', name: 'Ada' } } });
  };
  return { state, fetch };
}

/** The app's session: a token it refreshes (`refresh`), and the one client that sends it. */
function sessionClient(fetch: typeof globalThis.fetch, server: { valid: string }) {
  const auth = { token: 'tok-1', refreshes: 0 };
  const client = connectCore({
    url: 'http://localhost/graphql',
    fetch,
    preferGetMethod: false,
    exchanges: [
      cacheExchange,
      authExchange(async (utils) => ({
        addAuthToOperation: (operation) => utils.appendHeaders(operation, { authorization: `Bearer ${auth.token}` }),
        didAuthError: (error) => error.response?.status === 401,
        refreshAuth: async () => {
          auth.refreshes++;
          auth.token = server.valid;
        },
      })),
      fetchExchange,
    ],
  }).client;
  return { auth, client };
}

describe("a token refreshed in the one client (urql's auth exchange, through connect(options))", () => {
  it('a request refused with 401 goes again with the new token; the data stays in the client and on screen', async () => {
    const server = api401();
    const { auth, client } = sessionClient(server.fetch as typeof fetch, server.state);
    const api = connectCore(client);
    const states: WatchState<unknown>[] = [];
    const stop = api.watch(viewer, (state: WatchState<unknown>) => states.push(state));
    await expect.poll(() => (states.at(-1)?.data as { name?: string } | undefined)?.name).toBe('Ada');
    expect(server.state.sent).toEqual(['Bearer tok-1']);
    // The token expires on the API; the next request is refused, refreshed, sent again.
    server.state.valid = 'tok-2';
    const fetched = await api.fetch(viewer);
    expect((fetched as { name: string }).name).toBe('Ada');
    expect(auth.refreshes).toBe(1);
    expect(server.state.sent).toEqual(['Bearer tok-1', 'Bearer tok-1', 'Bearer tok-2']);
    // Nothing was dropped: the watcher never lost the data.
    expect(states.some((state, index) => index > 0 && state.data === undefined)).toBe(false);
    expect((states.at(-1)?.data as { name: string }).name).toBe('Ada');
    stop();
  });

  it('connect(signal) with a signal that keeps its client across the refresh: the same api, nothing dropped', async () => {
    const server = api401();
    const { client } = sessionClient(server.fetch as typeof fetch, server.state);
    const session = signal(client);
    const api = connect(session);
    const states: WatchState<unknown>[] = [];
    const stop = api.watch(viewer, (state: WatchState<unknown>) => states.push(state));
    await expect.poll(() => (states.at(-1)?.data as { name?: string } | undefined)?.name).toBe('Ada');
    server.state.valid = 'tok-2';
    await api.fetch(viewer);
    expect(api.client).toBe(client);
    expect(states.some((state, index) => index > 0 && state.data === undefined)).toBe(false);
    expect((states.at(-1)?.data as { name: string }).name).toBe('Ada');
    stop();
  });
});
