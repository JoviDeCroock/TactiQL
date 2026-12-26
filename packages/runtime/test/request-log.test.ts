/**
 * `requestLog(client)`: what each entry says happened. A cache's answer given at once is
 * `cache`; a response with neither data nor errors is `failed`, as the call that made it
 * fails; `after` names only an entry the log still has.
 */
import { readFileSync } from 'node:fs';
import { Client, cacheExchange, fetchExchange, gql } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { pipe, subscribe } from 'wonka';
import { describe, expect, it } from 'vitest';
import { connect, type CompiledDefinition } from '../src/client.ts';
import { afterCacheExchange } from '../src/index.ts';
import { lineOf, mockClientOf, requestLog } from '../src/testing.ts';
import { tagOf } from '../src/reasons.ts';
import { connect as connectSignals } from '../src/signals.ts';
import { effect } from '@preact/signals-core';
import { until } from './scenarios.ts';

const table = {
  roots: { query: 'Query', mutation: 'Mutation' },
  types: { Query: { viewer: 'User' }, Mutation: { rename: 'User' }, User: { id: 'ID!', name: 'String' } },
  possibleTypes: {},
};
const viewer: CompiledDefinition = {
  arity: 0,
  artifact: {
    kind: 'query',
    id: 'viewer',
    name: 'ViewerQuery',
    document: 'query ViewerQuery { viewer { __typename id name } }',
    typenames: ['User'],
  },
  variables: () => [{}, undefined],
  read: (data) => (data as { viewer: unknown }).viewer,
};
const rename = {
  kind: 'mutation' as const,
  id: 'rename',
  name: 'Rename',
  document: 'mutation Rename { rename { __typename id name } }',
  typenames: ['User'],
};

describe('requestLog()', () => {
  it("marks the cache's answer given at once (before the operation reached the log) as cache", async () => {
    let requests = 0;
    const client = mockClientOf(table, { query: { viewer: () => ({ id: '1', name: `answer ${++requests}` }) } });
    const query = gql`query ViewerQuery { viewer { __typename id name } }`;
    await client.query(query, {}).toPromise();
    const log = requestLog(client);
    expect((await client.query<any>(query, {}).toPromise()).data.viewer.name).toBe('answer 1');
    expect(requests).toBe(1);
    expect(log.map((entry) => entry.outcome)).toEqual(['cache']);
    log.stop();
  });

  it('starts the ids again after clear(): a step of a test reads after 1', async () => {
    const client = mockClientOf(table, {
      query: { viewer: () => ({ id: '1', name: 'Ada' }) },
      mutation: { rename: () => ({ id: '1', name: 'Grace' }) },
    });
    const api = connect(client);
    const log = requestLog(client);
    await api.fetch(viewer);
    await api.fetch(viewer);
    log.clear();
    const stop = api.watch(viewer, () => undefined);
    try {
      await until(() => expect(log.map(lineOf)).toEqual(['query ViewerQuery (call)']));
      log.clear();
      await api.mutation(rename, 'rename', {}, { refetch: ['User'] });
      await until(() =>
        expect(log.sent).toEqual(['mutation rename (call)', 'query ViewerQuery (mutation: rename) after 1']),
      );
      expect(log.map((entry) => entry.id)).toEqual([1, 2]);
    } finally {
      stop();
      log.stop();
    }
  });

  it('has a subscription in sent from the moment it is sent, before any event, also where it sees what the cache forwards', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const client = mockClientOf(
      {
        ...table,
        roots: { ...table.roots, subscription: 'Subscription' },
        types: { ...table.types, Subscription: { renamed: 'User' } },
      },
      {
        subscription: {
          renamed: async function* () {
            await held;
            yield { id: '1', name: 'Grace' };
          },
        },
      },
      { exchanges: [cacheExchange, afterCacheExchange()] },
    );
    const renamed = {
      kind: 'subscription' as const,
      id: 'renamed',
      name: 'RenamedSubscription',
      document: 'subscription RenamedSubscription { renamed { __typename id name } }',
      typenames: ['User'],
    };
    const log = requestLog(client);
    const events = connect(client).subscription(renamed, 'renamed')[Symbol.asyncIterator]();
    const first = events.next();
    try {
      await until(() => expect(log.length).toBe(1));
      expect(log.sent).toEqual([lineOf(log[0]!)]);
      expect(log.sent[0]).toMatch(/^subscription \S+ \(call\)$/);
      release();
      await first;
      expect(log.sent).toEqual([lineOf(log[0]!)]);
    } finally {
      release();
      await events.return?.();
      log.stop();
    }
  });

  it("says call on a preload's line, as on every call of the code but a mutation, also where the cache had it", async () => {
    const client = mockClientOf(table, { query: { viewer: () => ({ id: '1', name: 'Ada' }) } });
    const api = connect(client);
    const log = requestLog(client);
    await api.preload(viewer);
    await api.fetch(viewer, { requestPolicy: 'network-only' });
    expect(log.sent).toEqual(['query ViewerQuery (call: preload)', 'query ViewerQuery (call)']);
    log.clear();
    await api.preload(viewer);
    expect(log.lines).toEqual(['query ViewerQuery (call: preload) [cache]']);
    log.stop();
  });

  it("says call for each call the debugging guide's table names in its call row, for a watch started again too; mount for a live query", async () => {
    const guide = readFileSync(new URL('../../../docs/guide/debugging.md', import.meta.url), 'utf8');
    const row = guide.split('\n').find((line) => line.startsWith('| `call` |'))!;
    const named = [...row.matchAll(/`api\.(\w+)`/g)].map((name) => name[1]!);
    const client = mockClientOf(
      {
        ...table,
        roots: { ...table.roots, subscription: 'Subscription' },
        types: { ...table.types, Subscription: { renamed: 'User' } },
      },
      {
        query: { viewer: () => ({ id: '1', name: 'Ada' }) },
        subscription: {
          renamed: async function* () {
            yield { id: '1', name: 'Grace' };
          },
        },
      },
    );
    const api = connect(client);
    const renamed = {
      kind: 'subscription' as const,
      id: 'renamed',
      name: 'Renamed',
      document: 'subscription Renamed { renamed { __typename id name } }',
      typenames: ['User'],
    };
    const network = { requestPolicy: 'network-only' } as const;
    const calls: Record<string, () => Promise<unknown>> = {
      fetch: () => api.fetch(viewer, network),
      query: () => api.query(viewer.artifact, viewer.variables, viewer.read, network),
      preload: () => api.preload(viewer),
      subscription: async () => {
        for await (const _ of api.subscription(renamed, 'renamed'));
      },
      watch: async () => {
        const first = api.watch(viewer, () => undefined);
        await until(() => expect(log.sent.at(-1)).toBe('query ViewerQuery (call)'));
        first();
        const again = api.watch(viewer, () => undefined);
        await until(() => expect(log.lines.at(-1)).toBe('query ViewerQuery (call) [cache]'));
        again();
      },
    };
    expect(named.toSorted()).toEqual(Object.keys(calls).toSorted());
    const log = requestLog(client);
    for (const name of named) await calls[name]!();
    expect(
      log.map((entry) => entry.reason),
      log.lines.join('\n'),
    ).toEqual(Array(log.length).fill('call'));
    expect(log.lines).toContain('query ViewerQuery (call: preload) [cache]');
    log.clear();
    const live = connectSignals(client).live(viewer);
    const stop = effect(() => void live.data.value);
    try {
      await until(() => expect(live.data.peek()).toEqual({ __typename: 'User', id: '1', name: 'Ada' }));
      expect(log.map((entry) => entry.reason)).toEqual(Array(log.length).fill('mount'));
    } finally {
      stop();
      log.stop();
    }
  });

  it('says what was sent, and why, in one read (sent); every entry with what answered it (lines); lines() throws', async () => {
    let requests = 0;
    const client = mockClientOf(table, { query: { viewer: () => ({ id: '1', name: `answer ${++requests}` }) } });
    const api = connect(client);
    const log = requestLog(client);
    await api.fetch(viewer);
    await api.fetch(viewer, { requestPolicy: 'cache-first' });
    await api.fetch(viewer);
    expect(requests).toBe(2);
    expect(log.sent).toEqual(['query ViewerQuery (call)', 'query ViewerQuery (call)']);
    expect(log.lines).toEqual([
      'query ViewerQuery (call)',
      'query ViewerQuery (call) [cache]',
      'query ViewerQuery (call)',
    ]);
    // A property: reading it without calling cannot pass for something else, and calling it fails.
    expect(Array.isArray(log.lines)).toBe(true);
    expect(() => (log.lines as unknown as () => string[])()).toThrow(TypeError);
    log.stop();
  });

  it('links an entry only to one the log still has: after clear(), what the cleared mutation caused has no after', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let name = 'Ada';
    const client = mockClientOf(table, {
      query: { viewer: () => ({ id: '1', name }) },
      mutation: { rename: async () => (await held, { id: '1', name: (name = 'Grace') }) },
    });
    const api = connect(client);
    const names: unknown[] = [];
    const { unsubscribe } = pipe(
      client.query<any>(
        gql`query ViewerQuery { viewer { __typename id name } }`,
        {},
        { additionalTypenames: ['User'] },
      ),
      subscribe((result) => names.push(result.data?.viewer.name)),
    );
    const log = requestLog(client);
    await until(() => expect(names).toEqual(['Ada']));
    const renaming = api.mutation(rename, 'rename');
    await until(() => expect(log.at(-1)?.operation).toBe('rename'));
    log.clear();
    release();
    await renaming;
    await until(() => expect(names.at(-1)).toBe('Grace'));
    expect(log).toEqual([
      expect.objectContaining({
        reason: 'mutation',
        cause: { name: 'rename', types: ['User'], rule: 'it can hold User' },
        outcome: 'network',
      }),
    ]);
    expect(log[0]!.after).toBeUndefined();
    unsubscribe();
    log.stop();
  });

  describe.each([
    ['document cache', () => cacheExchange],
    ['Graphcache', () => graphcache()],
  ] as const)('%s', (_name, cache) => {
    it("marks a cache-and-network call's cache hit as cache, and the request it asks again as network (QA round 7, finding 7)", async () => {
      let requests = 0;
      const client = new Client({
        url: 'http://localhost/graphql',
        exchanges: [cache(), fetchExchange],
        fetch: async () =>
          Response.json({ data: { viewer: { __typename: 'User', id: '1', name: `answer ${++requests}` } } }),
      });
      const api = connect(client);
      expect(await api.fetch(viewer)).toEqual({ __typename: 'User', id: '1', name: 'answer 1' });
      const log = requestLog(client);
      expect(await api.fetch(viewer, { requestPolicy: 'cache-and-network' })).toEqual({
        __typename: 'User',
        id: '1',
        name: 'answer 2',
      });
      expect(requests).toBe(2);
      await until(() =>
        expect(log.map((entry) => [entry.reason, entry.outcome])).toEqual([
          ['call', 'cache'],
          ['stale', 'network'],
        ]),
      );
      expect(log[1]).toMatchObject({ cause: { name: 'cache-and-network' }, after: log[0]!.id });
      log.stop();
    });

    it('marks a response with neither data nor errors as failed: a call, a mounted query, a mutation', async () => {
      let requests = 0;
      const client = new Client({
        url: 'http://localhost/graphql',
        exchanges: [cache(), fetchExchange],
        fetch: async () => (requests++, Response.json({ data: null })),
      });
      const api = connect(client);
      const log = requestLog(client);
      await expect(api.fetch(viewer)).rejects.toThrow('neither data nor errors');
      await expect(api.mutation(rename, 'rename')).rejects.toThrow('neither data nor errors');
      const { unsubscribe } = pipe(
        client.query(gql`query Mounted { viewer { __typename id } }`, {}),
        subscribe(() => {}),
      );
      await until(() => expect(log.length).toBe(3));
      await until(() =>
        expect(log.map((entry) => [entry.kind, entry.outcome])).toEqual([
          ['query', 'failed'],
          ['mutation', 'failed'],
          ['query', 'failed'],
        ]),
      );
      expect(requests).toBe(3);
      unsubscribe();
      log.stop();
    });
  });
});

// Graphcache (9.0.3) asks a query again by itself when another query's answer changes what
// it reads. Forced: K is answered (viewer 1, with its name), then Q's answer moves `viewer`
// to user 2, whose name the cache does not have.
describe("Graphcache's own re-ask of a query that a query's answer left without its data", () => {
  const K = gql`query K { viewer { __typename id name } }`;
  const Q = gql`query Q { viewer { __typename id } }`;
  const viewerOfK: CompiledDefinition = {
    arity: 0,
    artifact: {
      kind: 'query',
      id: 'K',
      name: 'K',
      document: 'query K { viewer { __typename id name } }',
      typenames: ['User'],
    },
    variables: () => [{}, undefined],
    read: (data) => (data as { viewer: unknown }).viewer,
  };
  const setup = (held?: Promise<void>) => {
    const sent: string[] = [];
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [graphcache(), afterCacheExchange(), fetchExchange],
      preferGetMethod: false,
      fetch: async (_url, init) => {
        const { operationName } = JSON.parse(String(init?.body)) as { operationName: string };
        const count = sent.push(operationName);
        if (operationName === 'Q') return Response.json({ data: { viewer: { __typename: 'User', id: '2' } } });
        if (count > 1) await held;
        return Response.json({
          data: { viewer: { __typename: 'User', id: count > 1 ? '2' : '1', name: `k${count}` } },
        });
      },
    });
    return { client, sent };
  };

  it("while K's request is on its way: the re-ask is answered by that request", async () => {
    let release!: () => void;
    const { client, sent } = setup(new Promise<void>((resolve) => (release = resolve)));
    const log = requestLog(client);
    const reader = pipe(
      client.query(K, {}),
      subscribe(() => {}),
    );
    await until(() => expect(log[0]?.outcome).toBe('network'));
    const again = pipe(
      client.query(K, {}, { requestPolicy: 'network-only' }),
      subscribe(() => {}),
    );
    await until(() => expect(sent).toEqual(['K', 'K']));
    await client.query(Q, {}, { requestPolicy: 'network-only' }).toPromise();
    // The cache asked K again, and sent nothing more: K's request is on its way.
    await until(() => expect(log.map((entry) => entry.detail)).toContain('asks #2 again'));
    expect(sent).toEqual(['K', 'K', 'Q']);
    release();
    await until(() => expect(log.every((entry) => entry.outcome)).toBe(true));
    expect(log.at(-1)).toMatchObject({ outcome: 'cache', detail: "asks #2 again, answered by #2's request" });
    again.unsubscribe();
    reader.unsubscribe();
    log.stop();
  });

  // With nothing of K on its way, Graphcache reads K, misses, and sends nothing (the keys it
  // asks again while a query's answer passes are inside its loop guard); urql has handed K's
  // last result out again as stale to its readers when that ask passed. tactiql sees the ask
  // leave the exchanges with no answer and no request, and asks K once itself.
  it('with nothing of K on its way: Graphcache sends nothing, tactiql asks K once, and says why', async () => {
    const { client, sent } = setup();
    const log = requestLog(client);
    const states: { data: unknown; loading: boolean }[] = [];
    const stop = connect(client).watch(viewerOfK, (state: { data: unknown; loading: boolean }) => states.push(state));
    try {
      await until(() => expect(states.at(-1)?.loading).toBe(false));
      await client.query(Q, {}, { requestPolicy: 'network-only' }).toPromise();
      await until(() => expect(states.at(-1)).toMatchObject({ loading: false, data: { id: '2', name: 'k3' } }));
      expect(sent).toEqual(['K', 'Q', 'K']);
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

  it('api.live: what the dropped ask left loading settles', async () => {
    const { client, sent } = setup();
    const live = connectSignals(client).live(viewerOfK);
    const stops = [effect(() => void live.data.value), effect(() => void live.loading.value)];
    try {
      await until(() => expect(live.loading.peek()).toBe(false));
      await client.query(Q, {}, { requestPolicy: 'network-only' }).toPromise();
      await until(() =>
        expect({ loading: live.loading.peek(), data: live.data.peek() }).toMatchObject({
          loading: false,
          data: { id: '2', name: 'k3' },
        }),
      );
      expect(sent).toEqual(['K', 'Q', 'K']);
    } finally {
      for (const stop of stops) stop();
    }
  });

  it('while our ask for the dropped one is on its way, the cache drops another: nothing more is sent', async () => {
    let release!: () => void;
    const { client, sent } = setup(new Promise<void>((resolve) => (release = resolve)));
    const states: { data: unknown; loading: boolean }[] = [];
    const stop = connect(client).watch(viewerOfK, (state: { data: unknown; loading: boolean }) => states.push(state));
    try {
      await until(() => expect(states.at(-1)?.loading).toBe(false));
      await client.query(Q, {}, { requestPolicy: 'network-only' }).toPromise();
      // Our ask is held; Q's answer passes again and the cache asks K again, and drops it.
      await until(() => expect(sent).toEqual(['K', 'Q', 'K']));
      await client.query(Q, {}, { requestPolicy: 'network-only' }).toPromise();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(sent).toEqual(['K', 'Q', 'K', 'Q']);
      release();
      await until(() => expect(states.at(-1)).toMatchObject({ loading: false, data: { id: '2', name: 'k3' } }));
      expect(sent).toEqual(['K', 'Q', 'K', 'Q']);
    } finally {
      release();
      stop();
    }
  });

  it('a reader that leaves as the cache drops its ask: nothing is sent', async () => {
    const { client, sent } = setup();
    const states: { loading: boolean }[] = [];
    const stop = connect(client).watch(viewerOfK, (state: { loading: boolean }) => states.push(state));
    await until(() => expect(states.at(-1)?.loading).toBe(false));
    // Seen after tactiql's own look at the ask (it subscribed first): the reader leaves at once.
    const leaving = pipe(
      client.operations$,
      subscribe((operation) => {
        if (operation.kind === 'query' && tagOf(operation)?.reasked) stop();
      }),
    );
    await client.query(Q, {}, { requestPolicy: 'network-only' }).toPromise();
    await new Promise((resolve) => setTimeout(resolve, 20));
    leaving.unsubscribe();
    expect(sent).toEqual(['K', 'Q']);
  });
});
