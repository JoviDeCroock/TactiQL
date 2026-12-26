/**
 * The answer ledger and `afterCacheExchange()` where an app builds the client: the exchange's
 * position, a client on Graphcache's own `cacheExchange()`, `connect(options)` with exchanges of
 * the app's own. One query and variables, as test/answer-order-property.test.ts: the server answers
 * `v<mutations run>#<request>` and holds every answer after the first until released.
 */
import { effect } from '@preact/signals-core';
import {
  Client,
  cacheExchange,
  createRequest,
  fetchExchange,
  makeOperation,
  mapExchange,
  type Exchange,
} from '@urql/core';
import { cacheExchange as ownGraphcache } from '@urql/exchange-graphcache';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pipe, subscribe } from 'wonka';
import type { CompiledDefinition } from '../src/client.ts';
import { toDocument, type OperationArtifact } from '../src/index.ts';
import { afterCacheExchange } from '../src/reasons.ts';
import { connect, refetch } from '../src/signals.ts';
import { requestLog } from '../src/testing.ts';
import { until } from './scenarios.ts';

const definition: CompiledDefinition = {
  arity: 0,
  artifact: {
    kind: 'query',
    name: 'NewestQuery',
    id: 'qa-newest-query',
    document: 'query NewestQuery { todo { __typename id text } }',
    typenames: ['Todo'],
  },
  variables: () => [{}, undefined],
  read: (data) => (data as { todo: { text: string } }).todo,
};
const bump: OperationArtifact = {
  kind: 'mutation',
  name: 'Bump',
  id: 'qa-bump',
  document: 'mutation Bump { bump }',
  typenames: [],
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function createServer() {
  const server = {
    version: 0,
    requests: 0,
    held: [] as { request: number; release: () => void }[],
    fetch: (async (_url: unknown, init?: { body?: unknown }) => {
      const body = JSON.parse(String(init?.body)) as { query: string };
      if (body.query.includes('mutation')) {
        server.version++;
        return Response.json({ data: { bump: true } });
      }
      const request = ++server.requests;
      const text = `v${server.version}#${request}`;
      if (request > 1) await new Promise<void>((release) => server.held.push({ request, release }));
      return Response.json({ data: { todo: { __typename: 'Todo', id: 't1', text } } });
    }) as unknown as typeof fetch,
    release(request: number) {
      const index = server.held.findIndex((each) => each.request === request);
      if (index < 0)
        throw new Error(`request ${request} is not held (held: ${server.held.map((each) => each.request).join(',')})`);
      server.held.splice(index, 1)[0]!.release();
    },
  };
  return server;
}

const keys = { Todo: (todo: { id?: unknown }) => String(todo.id) };
const passthrough = (): Exchange => mapExchange({ onOperation: (operation) => operation });
/** An exchange that holds every operation a moment (an auth exchange refreshing a token). */
const holding = (): Exchange => mapExchange({ onOperation: async (operation) => (await sleep(1), operation) });

/**
 * A refetch (request 2, computed before the mutation) answers after the query the mutation asked
 * again (request 3): what the screen shows, and what the cache holds, in the end.
 */
async function olderAnswerLast(client: Client) {
  const server = (client as unknown as { server: ReturnType<typeof createServer> }).server;
  const log = requestLog(client);
  const api = connect(client);
  const live = api.live(definition);
  const shown = () => (live.data.peek() as { text: string } | undefined)?.text;
  const stop = effect(() => void live.data.value);
  try {
    await until(() => expect(shown()).toBe('v0#1'));
    const refetched = refetch(live).catch(() => {});
    await until(() => expect(server.held.map((each) => each.request)).toEqual([2]));
    const mutated = api.mutation(bump, 'bump', {}, { refetch: ['Todo'] });
    await until(() => expect(server.held.map((each) => each.request)).toEqual([2, 3]));
    server.release(3);
    await mutated;
    await until(() => expect(shown()).toBe('v1#3'));
    server.release(2);
    await refetched;
    await sleep(20);
    const cached = client.readQuery(toDocument(definition.artifact), {}, { requestPolicy: 'cache-only' });
    return {
      shown: shown(),
      cached: (cached?.data as { todo?: { text?: string } } | undefined)?.todo?.text,
      lines: log.lines.join(' | '),
    };
  } finally {
    for (const each of server.held.splice(0)) each.release();
    log.stop();
    stop();
    live.dispose();
  }
}

const withServer = (make: (server: ReturnType<typeof createServer>) => Client): Client => {
  const server = createServer();
  return Object.assign(make(server), { server });
};

describe('the ledger and afterCacheExchange() where the app builds the client', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  afterEach(() => warn.mockClear());

  it.each([
    [
      '[cacheExchange, afterCacheExchange(), fetch]',
      (): Exchange[] => [cacheExchange, afterCacheExchange(), fetchExchange],
    ],
    ['[normalizedCache, fetch]', (): Exchange[] => [graphcache({ keys }), fetchExchange]],
    // A line kept from before normalizedCache(), on either side of it: the one in it acts, and nothing is said.
    [
      '[normalizedCache, afterCacheExchange(), fetch]',
      (): Exchange[] => [graphcache({ keys }), afterCacheExchange(), fetchExchange],
    ],
    [
      '[afterCacheExchange(), normalizedCache, fetch]',
      (): Exchange[] => [afterCacheExchange(), graphcache({ keys }), fetchExchange],
    ],
  ] as const)('G0 control: %s: screen and cache end on the newer answer', async (_name, exchanges) => {
    const client = withServer(
      (server) =>
        new Client({
          url: 'http://localhost/graphql',
          exchanges: exchanges(),
          fetch: server.fetch,
          preferGetMethod: false,
        }),
    );
    const end = await olderAnswerLast(client);
    expect([end.shown, end.cached], end.lines).toEqual(['v1#3', 'v1#3']);
    expect(warn).not.toHaveBeenCalled();
  });

  it('G1 afterCacheExchange() listed before the document cache: development says the line once, and the log never says superseded for an answer that shows', async () => {
    const client = withServer(
      (server) =>
        new Client({
          url: 'http://localhost/graphql',
          exchanges: [afterCacheExchange(), cacheExchange, fetchExchange],
          fetch: server.fetch,
          preferGetMethod: false,
        }),
    );
    const end = await olderAnswerLast(client);
    const said = warn.mock.calls
      .map((call) => String(call[0]))
      .filter((each) => each.includes('listed above the cache'));
    expect(said, end.lines).toHaveLength(1);
    expect(said[0]).toContain('data from before the mutation');
    expect(said[0]).toContain('exchanges: [cacheExchange, afterCacheExchange(), fetchExchange]');
    // Above the cache it drops nothing: what it would drop, the cache has stored already and shows.
    expect(end.lines).not.toContain('superseded');
  });

  it.each([
    ['[first, graphcache, fetch]', (): Exchange[] => [passthrough(), graphcache({ keys }), fetchExchange]],
    ['[graphcache, fetch]', (): Exchange[] => [graphcache({ keys }), fetchExchange]],
    ['[first, cacheExchange, fetch]', (): Exchange[] => [passthrough(), cacheExchange, fetchExchange]],
    // Right after the cache, not right before fetchExchange: an exchange that holds operations goes after it (README).
    [
      '[first, graphcache, holding, fetch]',
      (): Exchange[] => [passthrough(), graphcache({ keys }), holding(), fetchExchange],
    ],
    [
      '[first, cacheExchange, holding, fetch]',
      (): Exchange[] => [passthrough(), cacheExchange, holding(), fetchExchange],
    ],
  ] as const)(
    'G2 connect({ exchanges: %s }): afterCacheExchange() ends up after the cache (README: "connect(options) puts it there by itself")',
    async (_name, exchanges) => {
      const server = createServer();
      const api = connect({
        url: 'http://localhost/graphql',
        exchanges: exchanges(),
        fetch: server.fetch,
        preferGetMethod: false,
      } as never);
      const client = Object.assign(api.client, { server });
      const end = await olderAnswerLast(client);
      expect([end.shown, end.cached], end.lines).toEqual(['v1#3', 'v1#3']);
    },
  );

  it.each([
    [
      'connect({ exchanges: [cacheExchange(graphcache), fetch] })',
      (fetch: typeof globalThis.fetch): Client =>
        connect({
          url: 'http://localhost/graphql',
          exchanges: [ownGraphcache({ keys }), fetchExchange],
          fetch,
          preferGetMethod: false,
        } as never).client,
    ],
    [
      'new Client({ exchanges: [cacheExchange(graphcache), afterCacheExchange(), fetch] })',
      (fetch: typeof globalThis.fetch): Client =>
        new Client({
          url: 'http://localhost/graphql',
          exchanges: [ownGraphcache({ keys }), afterCacheExchange(), fetchExchange],
          fetch,
          preferGetMethod: false,
        }),
    ],
  ] as const)(
    "G6 %s: Graphcache's own cacheExchange() where tactiql sees what the cache forwards throws at the first query, with the line to change, and sends nothing",
    async (_name, make) => {
      const server = createServer();
      const client = make(server.fetch);
      await expect(client.query(toDocument(definition.artifact), {}).toPromise()).rejects.toThrow(
        "Put normalizedCache in its place, with the same options: import { normalizedCache } from '@tactiql/runtime/graphcache'",
      );
      expect(server.requests).toBe(0);
    },
  );

  it("G3 an app's own client on Graphcache's own cacheExchange(), without afterCacheExchange(): what the user sees after an older answer, and development says what to do", async () => {
    const client = withServer(
      (server) =>
        new Client({
          url: 'http://localhost/graphql',
          exchanges: [ownGraphcache({ keys }), fetchExchange],
          fetch: server.fetch,
          preferGetMethod: false,
        }),
    );
    const end = await olderAnswerLast(client);
    const said = warn.mock.calls.map((call) => String(call[0])).join('\n');
    // Known: it can show data from before the mutation. Development says so, and the line that fixes it, once.
    expect(
      end.shown === 'v1#3' ||
        /data from before the mutation[^]*exchanges: \[normalizedCache\(\{ \.\.\.graphcache \}\), fetchExchange\]/.test(
          said,
        ),
      `shown ${end.shown}, cached ${end.cached}, warned: ${said || 'nothing'}; ${end.lines}`,
    ).toBe(true);
  });

  it("G7 an app's own client on Graphcache's own cacheExchange(), without afterCacheExchange(): once the cache asks a query again from its own data, development says once to use normalizedCache", async () => {
    const client = withServer(
      (server) =>
        new Client({
          url: 'http://localhost/graphql',
          exchanges: [ownGraphcache({ keys }), fetchExchange],
          fetch: server.fetch,
          preferGetMethod: false,
        }),
    );
    const server = (client as unknown as { server: ReturnType<typeof createServer> }).server;
    const live = connect(client).live(definition);
    const stop = effect(() => void live.data.value);
    try {
      await until(() => expect((live.data.peek() as { text: string } | undefined)?.text).toBe('v0#1'));
      expect(warn).not.toHaveBeenCalled();
      // Another query's answer writes the todo: Graphcache asks NewestQuery again from its own data.
      const other = client
        .query('query OtherQuery { todo { __typename id text } }', {}, { requestPolicy: 'network-only' })
        .toPromise();
      await until(() => expect(server.held.map((each) => each.request)).toEqual([2]));
      server.release(2);
      await other;
      await until(() => expect((live.data.peek() as { text: string } | undefined)?.text).toBe('v0#2'));
      const said = warn.mock.calls.map((call) => String(call[0])).filter((each) => each.includes('from its own data'));
      expect(said).toHaveLength(1);
      expect(said[0]).toContain('NewestQuery');
      expect(said[0]).toContain('exchanges: [normalizedCache({ ...graphcache }), fetchExchange]');
    } finally {
      for (const each of server.held.splice(0)) each.release();
      stop();
      live.dispose();
    }
  });

  it.each([
    ['no cache', (): Exchange[] => [fetchExchange]],
    ["urql's document cache", (): Exchange[] => [cacheExchange, fetchExchange]],
  ] as const)(
    "G8 an app's own client on %s that calls client.reexecuteOperation() itself is told nothing: no cache asked",
    async (_name, exchanges) => {
      const server = createServer();
      const client = new Client({
        url: 'http://localhost/graphql',
        exchanges: exchanges(),
        fetch: server.fetch,
        preferGetMethod: false,
      });
      connect(client);
      const operation = client.createRequestOperation(
        'query',
        createRequest('query OwnQuery { todo { __typename id text } }', {}),
      );
      const answers: unknown[] = [];
      const reading = pipe(
        client.executeRequestOperation(operation),
        subscribe((result) => void answers.push(result.data)),
      );
      try {
        await until(() => expect(answers).toHaveLength(1));
        for (const requestPolicy of ['cache-first', 'cache-and-network'] as const) {
          const before = answers.length;
          client.reexecuteOperation(makeOperation('query', operation, { ...operation.context, requestPolicy }));
          await until(() => {
            for (const each of server.held.splice(0)) each.release();
            expect(answers.length).toBeGreaterThan(before);
          });
        }
        expect(warn).not.toHaveBeenCalled();
      } finally {
        reading.unsubscribe();
      }
    },
  );

  it("G4 two clients, the same query: one client's newer answer never drops the other client's", async () => {
    const make = () =>
      withServer(
        (server) =>
          new Client({
            url: 'http://localhost/graphql',
            exchanges: [cacheExchange, afterCacheExchange(), fetchExchange],
            fetch: server.fetch,
            preferGetMethod: false,
          }),
      );
    const [one, two] = [make(), make()];
    const first = await olderAnswerLast(one);
    const apiTwo = connect(two);
    const live = apiTwo.live(definition);
    const stop = effect(() => void live.data.value);
    try {
      await until(() => expect((live.data.peek() as { text: string } | undefined)?.text).toBe('v0#1'));
      expect(first.shown).toBe('v1#3');
    } finally {
      stop();
      live.dispose();
    }
  });

  it('G5 the newer request fails, then the older answer comes with data: refetch rejects; what shows is never older than what showed', async () => {
    const server = createServer();
    let failNext = false;
    const fetch = (async (url: unknown, init?: { body?: unknown }) => {
      const response = await (server.fetch as never as (url: unknown, init?: unknown) => Promise<Response>)(url, init);
      if (failNext && server.requests === 3) {
        failNext = false;
        return Response.json({ errors: [{ message: 'down' }] });
      }
      return response;
    }) as unknown as typeof globalThis.fetch;
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [cacheExchange, afterCacheExchange(), fetchExchange],
      fetch,
      preferGetMethod: false,
    });
    const log = requestLog(client);
    const api = connect(client);
    const live = api.live(definition);
    const shown = () => (live.data.peek() as { text: string } | undefined)?.text;
    const stop = effect(() => void live.data.value);
    try {
      await until(() => expect(shown()).toBe('v0#1'));
      const older = refetch(live).then(
        () => 'resolved',
        () => 'rejected',
      );
      await until(() => expect(server.held.map((each) => each.request)).toEqual([2]));
      await api.mutation(bump, 'bump', {}, { refetch: false });
      failNext = true;
      const newer = refetch(live).then(
        () => 'resolved',
        () => 'rejected',
      );
      await until(() => expect(server.held.map((each) => each.request)).toEqual([2, 3]));
      server.release(3);
      expect(await newer).toBe('rejected');
      server.release(2);
      await Promise.race([older, sleep(500)]);
      await sleep(20);
      // v0#2 was computed before the mutation: showing it after the mutation settled would be older data than the client wrote.
      expect(shown(), log.lines.join(' | ')).toBe('v0#1');
    } finally {
      for (const each of server.held.splice(0)) each.release();
      log.stop();
      stop();
      live.dispose();
    }
  });
});
