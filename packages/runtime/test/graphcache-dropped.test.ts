/**
 * Graphcache's dropped re-ask (reasons.ts `dropped`), with `afterCacheExchange()` right after
 * the cache, as an app's own client takes it. K reads `viewer { id name }`, Q reads
 * `viewer { id }`; Q's answer moves `viewer` to a user whose name the cache lacks, so
 * Graphcache asks K again inside its loop guard and sends nothing: tactiql asks K once.
 */
import { Client, fetchExchange, gql, makeOperation, mapExchange, type Exchange } from '@urql/core';
import { cacheExchange as ownGraphcache } from '@urql/exchange-graphcache';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connect, type CompiledDefinition } from '../src/client.ts';
import { afterCacheExchange } from '../src/index.ts';
import { lineOf, requestLog } from '../src/testing.ts';
import { until } from './scenarios.ts';

const Q = gql`query Q { viewer { __typename id } }`;
const definition = (name: string, fields: string): CompiledDefinition => ({
  arity: 0,
  artifact: {
    kind: 'query',
    id: name,
    name,
    document: `query ${name} { viewer { __typename id ${fields} } }`,
    typenames: ['User'],
  },
  variables: () => [{}, undefined],
  read: (data) => (data as { viewer: unknown }).viewer,
});
const viewerOfK = definition('K', 'name');
const viewerOfK2 = definition('K2', 'name email');

type State = { data: unknown; loading: boolean; error?: unknown };

/** A Graphcache client; `exchanges` places the cache among others (`afterCacheExchange()` right after it by default). */
function setup(
  exchanges: (cache: Exchange) => Exchange[] = (cache) => [cache, afterCacheExchange(), fetchExchange],
  options: Record<string, unknown> = {},
) {
  const server = { user: 1, sent: [] as string[], failK: false, headers: [] as (string | null)[] };
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: exchanges(graphcache()),
    preferGetMethod: false,
    ...options,
    fetch: async (_url, init) => {
      const { operationName } = JSON.parse(String(init?.body)) as { operationName: string };
      server.sent.push(operationName);
      server.headers.push(new Headers(init?.headers).get('x-app'));
      if (operationName === 'Q')
        return Response.json({ data: { viewer: { __typename: 'User', id: String(server.user) } } });
      if (server.failK) throw new TypeError('offline');
      return Response.json({
        data: {
          viewer: {
            __typename: 'User',
            id: String(server.user),
            name: `user ${server.user}`,
            email: `u${server.user}@x`,
          },
        },
      });
    },
  });
  return { client, server };
}

/** Q's answer moves the viewer to `user`: the cache asks K again and drops it. */
const move = async (client: Client, server: { user: number }, user: number) => {
  server.user = user;
  await client.query(Q, {}, { requestPolicy: 'network-only' }).toPromise();
};

/** Every entry of the log has its outcome: nothing it saw is on its way. */
const settled = (log: ReturnType<typeof requestLog>) =>
  until(() => expect(log.every((entry) => entry.outcome)).toBe(true));

afterEach(() => vi.restoreAllMocks());

describe('the cache drops its own ask of a query: asked once', () => {
  // urql has handed K's last result out again as stale to its readers when that ask passed; tactiql
  // sees the ask leave the exchanges with no answer and no request.
  it('one drop is asked once, and the log says why', async () => {
    const { client, server } = setup();
    const log = requestLog(client);
    const states: State[] = [];
    const stop = connect(client).watch(viewerOfK, (state: State) => states.push(state));
    try {
      await until(() => expect(states.at(-1)?.loading).toBe(false));
      await move(client, server, 2);
      await until(() => expect(states.at(-1)).toMatchObject({ loading: false, data: { id: '2', name: 'user 2' } }));
      await settled(log);
      expect(server.sent).toEqual(['K', 'Q', 'K']);
      expect(log.map((entry) => [lineOf(entry), entry.outcome, entry.detail])).toEqual([
        ['query K (call)', 'network', undefined],
        ['query Q (mount)', 'network', undefined],
        ['query K (cache)', 'cancelled', 'asks #1 again, the cache sent nothing: asked as #4'],
        ['query K (stale: dropped) after 3', 'network', 'the cache dropped #3'],
      ]);
    } finally {
      stop();
      log.stop();
    }
  });

  it('a second drop in another task (the viewer changes twice) is asked too, without a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { client, server } = setup();
    const states: State[] = [];
    const stop = connect(client).watch(viewerOfK, (state: State) => states.push(state));
    try {
      await until(() => expect(states.at(-1)?.loading).toBe(false));
      await move(client, server, 2);
      await until(() => expect(states.at(-1)).toMatchObject({ loading: false, data: { id: '2', name: 'user 2' } }));
      await move(client, server, 3);
      await until(() => expect(states.at(-1)).toMatchObject({ loading: false, data: { id: '3', name: 'user 3' } }));
      expect(server.sent).toEqual(['K', 'Q', 'K', 'Q', 'K']);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });

  it('the ask fails (offline): the next drop, once the network is back, is asked', async () => {
    const { client, server } = setup();
    const states: State[] = [];
    const stop = connect(client).watch(viewerOfK, (state: State) => states.push(state));
    try {
      await until(() => expect(states.at(-1)?.loading).toBe(false));
      server.failK = true;
      await move(client, server, 2);
      // A failed refresh keeps the data, with its error.
      await until(() =>
        expect(states.at(-1)).toMatchObject({ loading: false, data: { id: '1' }, error: expect.anything() }),
      );
      expect(server.sent).toEqual(['K', 'Q', 'K']);
      server.failK = false;
      await move(client, server, 2);
      await until(() => expect(states.at(-1)).toMatchObject({ loading: false, data: { id: '2', name: 'user 2' } }));
      expect(server.sent).toEqual(['K', 'Q', 'K', 'Q', 'K']);
    } finally {
      stop();
    }
  });

  it('an exchange before the cache that reads fetchOptions to add a header (as urql documents it): asked, with the header', async () => {
    const addHeader = mapExchange({
      onOperation(operation) {
        const given = operation.context.fetchOptions;
        const fetchOptions = typeof given === 'function' ? given() : (given ?? {});
        return makeOperation(operation.kind, operation, {
          ...operation.context,
          fetchOptions: { ...fetchOptions, headers: { ...(fetchOptions.headers as object), 'x-app': 'header' } },
        });
      },
    });
    const { client, server } = setup((cache) => [addHeader, cache, afterCacheExchange(), fetchExchange]);
    const states: State[] = [];
    const stop = connect(client).watch(viewerOfK, (state: State) => states.push(state));
    try {
      await until(() => expect(states.at(-1)?.loading).toBe(false));
      await move(client, server, 2);
      await until(() => expect(states.at(-1)).toMatchObject({ loading: false, data: { id: '2', name: 'user 2' } }));
      expect(server.sent).toEqual(['K', 'Q', 'K']);
      expect(server.headers).toEqual(['header', 'header', 'header']);
    } finally {
      stop();
    }
  });

  it("the app's fetchOptions as a function: called once per request, its headers reach fetch, and the drop is asked", async () => {
    let calls = 0;
    const { client, server } = setup(undefined, { fetchOptions: () => (calls++, { headers: { 'x-app': 'fn' } }) });
    const states: State[] = [];
    const stop = connect(client).watch(viewerOfK, (state: State) => states.push(state));
    try {
      await until(() => expect(states.at(-1)?.loading).toBe(false));
      await move(client, server, 2);
      await until(() => expect(states.at(-1)).toMatchObject({ loading: false, data: { id: '2', name: 'user 2' } }));
      expect(server.headers).toEqual(['fn', 'fn', 'fn']);
      expect(calls).toBe(3);
    } finally {
      stop();
    }
  });

  it('two queries dropped in one dispatch are each asked once', async () => {
    const { client, server } = setup();
    const one: State[] = [];
    const two: State[] = [];
    const api = connect(client);
    const stops = [
      api.watch(viewerOfK, (state: State) => one.push(state)),
      api.watch(viewerOfK2, (state: State) => two.push(state)),
    ];
    try {
      await until(() => expect(one.at(-1)?.loading === false && two.at(-1)?.loading === false).toBe(true));
      await move(client, server, 2);
      await until(() => expect(one.at(-1)).toMatchObject({ loading: false, data: { id: '2', name: 'user 2' } }));
      await until(() => expect(two.at(-1)).toMatchObject({ loading: false, data: { id: '2', email: 'u2@x' } }));
      expect(server.sent.slice(3).sort()).toEqual(['K', 'K2']);
    } finally {
      for (const stop of stops) stop();
    }
  });
});

// Two queries whose answers undo each other's data: A's answer gives the viewer `a`, B's gives
// it `b`. Each one's answer leaves the other without its data, and the cache drops its ask of
// the other. Asking each again for good would never end.
describe('two queries that undo each other', () => {
  it('one ask each, then a warning that names the loop; nothing more is sent', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sent: string[] = [];
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [graphcache(), afterCacheExchange(), fetchExchange],
      preferGetMethod: false,
      fetch: async (_url, init) => {
        const { operationName } = JSON.parse(String(init?.body)) as { operationName: string };
        sent.push(operationName);
        return Response.json({
          data: {
            viewer:
              operationName === 'A'
                ? { __typename: 'User', id: 'a', name: 'A' }
                : { __typename: 'User', id: 'b', email: 'B' },
          },
        });
      },
    });
    const log = requestLog(client);
    const api = connect(client);
    const a: State[] = [];
    const b: State[] = [];
    const stops = [api.watch(definition('A', 'name'), (state: State) => a.push(state))];
    try {
      await until(() => expect(a.at(-1)?.loading).toBe(false));
      stops.push(api.watch(definition('B', 'email'), (state: State) => b.push(state)));
      await until(() => expect(warn).toHaveBeenCalledOnce());
      await settled(log);
      expect(String(warn.mock.calls[0]![0])).toContain('two queries whose answers change what the other reads');
      // A, B; B's answer drops A: asked; A's answer drops B: asked; B's answer drops A again, in its wake: the loop.
      expect(sent).toEqual(['A', 'B', 'A', 'B']);
      expect(log.at(-1)).toMatchObject({
        outcome: 'cancelled',
        detail: "asks #4 again, the cache sent nothing: not asked, two queries undo each other's data",
      });
    } finally {
      for (const stop of stops) stop();
      log.stop();
    }
  });
});

describe("a client of the app's on Graphcache's own cacheExchange(), without afterCacheExchange()", () => {
  it('nothing is asked (the reader waits, as on urql alone), and development says once which line to add', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { client, server } = setup(() => [ownGraphcache(), fetchExchange]);
    const states: State[] = [];
    const stop = connect(client).watch(viewerOfK, (state: State) => states.push(state));
    try {
      await until(() => expect(states.at(-1)?.loading).toBe(false));
      await move(client, server, 2);
      await until(() => expect(warn).toHaveBeenCalledOnce());
      // Said at the cache's first ask from its own data, before the reader has waited (see after-cache-position G7).
      expect(String(warn.mock.calls[0]![0])).toContain(
        "put normalizedCache from '@tactiql/runtime/graphcache' in place of its cacheExchange",
      );
      expect(server.sent).toEqual(['K', 'Q']);
      expect(states.at(-1)).toMatchObject({ loading: true, data: { id: '1' } });
      // Said once per client.
      await move(client, server, 3);
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      stop();
    }
  });

  it('connect(options) with normalizedCache() has it by itself: the drop is asked', async () => {
    const sent: string[] = [];
    const api = connect({
      url: 'http://localhost/graphql',
      exchanges: [graphcache(), fetchExchange],
      preferGetMethod: false,
      fetch: async (_url, init) => {
        const { operationName } = JSON.parse(String(init?.body)) as { operationName: string };
        const count = sent.push(operationName);
        if (operationName === 'Q') return Response.json({ data: { viewer: { __typename: 'User', id: '2' } } });
        return Response.json({
          data: { viewer: { __typename: 'User', id: count > 1 ? '2' : '1', name: `user ${count > 1 ? 2 : 1}` } },
        });
      },
    });
    const states: State[] = [];
    const stop = api.watch(viewerOfK, (state: State) => states.push(state));
    try {
      await until(() => expect(states.at(-1)?.loading).toBe(false));
      await api.client.query(Q, {}, { requestPolicy: 'network-only' }).toPromise();
      await until(() => expect(states.at(-1)).toMatchObject({ loading: false, data: { id: '2', name: 'user 2' } }));
      expect(sent).toEqual(['K', 'Q', 'K']);
    } finally {
      stop();
    }
  });
});
