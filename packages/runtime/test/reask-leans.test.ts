/**
 * An ask again of the network (`network-only`, a cache's or tactiql's own) of a key whose request
 * sent after this client's last write is on its way is not sent: that request's answer shows the
 * write (ledger.ts `leans`). It is sent after all when that request brings no data (an error, a
 * teardown before its answer), and a second write makes that request older than the write: the ask
 * after it is sent. Counted at the server. The client lists `afterCacheExchange()`, as `connect(options)`
 * does: with two requests of the key on their way, the ledger tells which one an answer is for. One query and variables, as after-cache-position.test.ts:
 * the server answers `v<mutations run>#<request>` and holds every answer after the first until
 * released (or fails it).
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
  type Operation,
  type OperationResult,
} from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { pipe, subscribe } from 'wonka';
import { describe, expect, it } from 'vitest';
import type { CompiledDefinition } from '../src/client.ts';
import { toDocument, type OperationArtifact } from '../src/index.ts';
import { afterCacheExchange } from '../src/reasons.ts';
import { connect, refetch } from '../src/signals.ts';
import { requestLog } from '../src/testing.ts';
import { compileLimit } from '../../../vitest.shared.ts';
import { until } from './scenarios.ts';

const definition: CompiledDefinition = {
  arity: 0,
  artifact: {
    kind: 'query',
    name: 'LeanQuery',
    id: 'lean-query',
    document: 'query LeanQuery { todo { __typename id text } }',
    typenames: ['Todo'],
  },
  variables: () => [{}, undefined],
  read: (data) => (data as { todo: { text: string } }).todo,
};
const bump: OperationArtifact = {
  kind: 'mutation',
  name: 'Bump',
  id: 'lean-bump',
  document: 'mutation Bump { bump }',
  typenames: [],
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function createServer() {
  const server = {
    version: 0,
    requests: 0,
    held: [] as { request: number; release: (fails?: boolean) => void }[],
    fetch: (async (_url: unknown, init?: { body?: unknown }) => {
      const body = JSON.parse(String(init?.body)) as { query: string };
      if (body.query.includes('mutation')) {
        server.version++;
        return Response.json({ data: { bump: true } });
      }
      const request = ++server.requests;
      const text = `v${server.version}#${request}`;
      const fails =
        request > 1 &&
        (await new Promise<boolean>((release) =>
          server.held.push({ request, release: (fails = false) => release(fails) }),
        ));
      if (fails) return new Response('down', { status: 500 });
      return Response.json({ data: { todo: { __typename: 'Todo', id: 't1', text } } });
    }) as unknown as typeof fetch,
    release(request: number, fails = false) {
      const index = server.held.findIndex((each) => each.request === request);
      if (index < 0)
        throw new Error(`request ${request} is not held (held: ${server.held.map((each) => each.request).join(',')})`);
      server.held.splice(index, 1)[0]!.release(fails);
    },
  };
  return server;
}

const keys = { Todo: (todo: { id?: unknown }) => String(todo.id) };
const caches = [
  ['document cache', (): Exchange => cacheExchange],
  ['Graphcache', (): Exchange => graphcache({ keys })],
] as const;

/** A reader of the query (an effect on `api.live`), the server, and an ask again of the query as a cache asks one. */
function scenario(cache: () => Exchange, after = true) {
  const server = createServer();
  // The query's operation as it reaches the network: what a cache asks again.
  let last: Operation | undefined;
  const edge = mapExchange({ onOperation: (operation) => void (operation.kind === 'query' && (last = operation)) });
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: [cache(), ...(after ? [afterCacheExchange()] : []), edge, fetchExchange],
    fetch: server.fetch,
    preferGetMethod: false,
  });
  const log = requestLog(client);
  const api = connect(client);
  const live = api.live(definition);
  const stop = effect(() => void live.data.value);
  const shown = () => (live.data.peek() as { text: string } | undefined)?.text;
  return {
    server,
    api,
    shown,
    log,
    /** A `network-only` ask again of the query, as a cache's own (untagged). */
    askAgain() {
      const {
        tactiql: _tag,
        tactiqlStamp: _stamp,
        tactiqlSent: _sent,
        meta: _meta,
        ...context
      } = last!.context as Operation['context'] & Record<string, unknown>;
      client.reexecuteOperation(makeOperation('query', last!, { ...context, requestPolicy: 'network-only' }));
    },
    /** The app's `refetch()` of the reader: a request of its own. */
    refetch: () => refetch(live).catch(() => {}),
    end() {
      for (const each of server.held.splice(0)) each.release();
      log.stop();
      stop();
      live.dispose();
    },
  };
}

describe.each(caches)(
  '%s: an ask again while a request of the key sent after the last write is on its way',
  (_name, cache) => {
    it(
      'is not sent: the request on its way answers it',
      async () => {
        const at = scenario(cache);
        try {
          await until(() => expect(at.shown()).toBe('v0#1'));
          await at.api.mutation(bump, 'bump', {}, { refetch: ['Todo'] });
          await until(() => expect(at.server.held.map((each) => each.request)).toEqual([2]));
          at.askAgain();
          await sleep(30);
          expect(at.server.requests, at.log.lines.join('\n')).toBe(2);
          at.server.release(2);
          await until(() => expect(at.shown()).toBe('v1#2'));
          await sleep(30);
          expect(at.server.requests, at.log.lines.join('\n')).toBe(2);
        } finally {
          at.end();
        }
      },
      compileLimit(1),
    );

    it(
      'is sent once that request answers with an error, and its answer shows',
      async () => {
        const at = scenario(cache);
        try {
          await until(() => expect(at.shown()).toBe('v0#1'));
          await at.api.mutation(bump, 'bump', {}, { refetch: ['Todo'] });
          await until(() => expect(at.server.held.map((each) => each.request)).toEqual([2]));
          at.askAgain();
          await sleep(30);
          expect(at.server.requests).toBe(2);
          at.server.release(2, true);
          await until(() => expect(at.server.held.map((each) => each.request)).toEqual([3]));
          at.server.release(3);
          await until(() => expect(at.shown()).toBe('v1#3'));
          await sleep(30);
          expect(at.server.requests, at.log.lines.join('\n')).toBe(3);
        } finally {
          at.end();
        }
      },
      compileLimit(1),
    );

    it(
      'a second write while that request is on its way: the ask after it is sent, once, and the answer after the second write shows',
      async () => {
        const at = scenario(cache);
        try {
          await until(() => expect(at.shown()).toBe('v0#1'));
          await at.api.mutation(bump, 'bump', {}, { refetch: ['Todo'] });
          await until(() => expect(at.server.held.map((each) => each.request)).toEqual([2]));
          at.askAgain();
          await at.api.mutation(bump, 'bump', {}, { refetch: ['Todo'] });
          await until(() => expect(at.server.held.map((each) => each.request)).toEqual([2, 3]));
          await sleep(30);
          expect(at.server.requests, at.log.lines.join('\n')).toBe(3);
          at.server.release(3);
          at.server.release(2);
          await until(() => expect(at.shown()).toBe('v2#3'));
          await sleep(30);
          expect(at.shown()).toBe('v2#3');
          expect(at.server.requests, at.log.lines.join('\n')).toBe(3);
        } finally {
          at.end();
        }
      },
      compileLimit(1),
    );
  },
);

// Without `afterCacheExchange()` the older answer reaches the client (with it, it is dropped before the
// cache as superseded): the document cache hands it out with its own operation.
describe.each([
  ...caches.map(([name, cache]) => [name, cache, true] as const),
  ['document cache, no afterCacheExchange()', caches[0][1], false] as const,
])('%s: an ask again leaning on a request while an older one is on its way too', (_name, cache, after) => {
  it(
    "the older one's answer leaves it leaning; the newer one's answers it",
    async () => {
      const at = scenario(cache, after);
      try {
        await until(() => expect(at.shown()).toBe('v0#1'));
        void at.refetch();
        await until(() => expect(at.server.held.map((each) => each.request)).toEqual([2]));
        // Asked again after the write while request 2, from before it, is on its way: sent (request 3).
        await at.api.mutation(bump, 'bump', {}, { refetch: ['Todo'] });
        await until(() => expect(at.server.held.map((each) => each.request)).toEqual([2, 3]));
        at.askAgain();
        at.server.release(2);
        await sleep(30);
        expect(at.server.requests, at.log.lines.join('\n')).toBe(3);
        at.server.release(3);
        await until(() => expect(at.shown()).toBe('v1#3'));
        await sleep(30);
        expect(at.server.requests, at.log.lines.join('\n')).toBe(3);
      } finally {
        at.end();
      }
    },
    compileLimit(1),
  );
});

describe.each(caches)(
  '%s: an ask again while only a request sent before the last write is on its way',
  (_name, cache) => {
    it(
      'is sent, and its answer shows',
      async () => {
        const at = scenario(cache);
        try {
          await until(() => expect(at.shown()).toBe('v0#1'));
          void at.refetch();
          await until(() => expect(at.server.held.map((each) => each.request)).toEqual([2]));
          await at.api.mutation(bump, 'bump', {}, { refetch: false });
          at.askAgain();
          await until(() => expect(at.server.held.map((each) => each.request)).toEqual([2, 3]));
          at.server.release(3);
          at.server.release(2);
          await until(() => expect(at.shown()).toBe('v1#3'));
          await sleep(30);
          expect(at.server.requests, at.log.lines.join('\n')).toBe(3);
        } finally {
          at.end();
        }
      },
      compileLimit(1),
    );
  },
);

/**
 * A reader of urql's own: urql's hook lets go of a reader's request and subscribes again as a render
 * commits, so the request on its way is torn down while the key is read again at once.
 */
function plainScenario(cache: () => Exchange) {
  const server = createServer();
  let last: Operation | undefined;
  const edge = mapExchange({ onOperation: (operation) => void (operation.kind === 'query' && (last = operation)) });
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: [cache(), afterCacheExchange(), edge, fetchExchange],
    fetch: server.fetch,
    preferGetMethod: false,
  });
  const log = requestLog(client);
  connect(client);
  const request = createRequest(toDocument(definition.artifact), {});
  let latest: OperationResult | undefined;
  const read = () =>
    pipe(
      client.executeQuery(request),
      subscribe((result) => void (latest = result)),
    );
  let reader = read();
  return {
    client,
    server,
    log,
    shown: () => (latest?.data as { todo?: { text?: string } } | undefined)?.todo?.text,
    /** A `network-only` ask again of the query, as a cache's own (untagged). */
    askAgain() {
      const {
        tactiql: _tag,
        tactiqlStamp: _stamp,
        tactiqlSent: _sent,
        meta: _meta,
        ...context
      } = last!.context as Operation['context'] & Record<string, unknown>;
      client.reexecuteOperation(makeOperation('query', last!, { ...context, requestPolicy: 'network-only' }));
    },
    /** The reader lets go of its request (urql tears it down) and subscribes again at once. */
    readAgain() {
      reader.unsubscribe();
      reader = read();
    },
    end() {
      for (const each of server.held.splice(0)) each.release();
      log.stop();
      reader.unsubscribe();
    },
  };
}

describe("document cache: an ask again while the cache's own ask again after a mutation is on its way", () => {
  it(
    'that request torn down before its answer, the key read again: one request more, and its answer shows',
    async () => {
      const at = plainScenario(() => cacheExchange);
      try {
        await until(() => expect(at.shown()).toBe('v0#1'));
        // The document cache asks the query again, network-only, for the type the mutation names.
        await at.client.mutation(toDocument(bump), {}, { additionalTypenames: ['Todo'] }).toPromise();
        await until(() => expect(at.server.held.map((each) => each.request)).toEqual([2]));
        at.askAgain();
        await sleep(30);
        expect(at.server.requests, at.log.lines.join('\n')).toBe(2);
        at.readAgain();
        // Request 2 is cancelled (the fixture's server does not hear of it); the document cache let go of
        // the key at the mutation: the reader's own request goes to the network, after the write, and
        // answers the ask too.
        await until(() =>
          expect(
            at.server.held.map((each) => each.request),
            at.log.lines.join('\n'),
          ).toEqual([2, 3]),
        );
        at.server.release(3);
        await until(() => expect(at.shown()).toBe('v1#3'));
        await sleep(30);
        expect(at.server.requests, at.log.lines.join('\n')).toBe(3);
      } finally {
        at.end();
      }
    },
    compileLimit(1),
  );
});

describe("document cache: the request an ask again leaned on torn down, the reader's own request after the write failing", () => {
  it(
    'the ask is sent after it, once, and its answer shows',
    async () => {
      const at = plainScenario(() => cacheExchange);
      try {
        await until(() => expect(at.shown()).toBe('v0#1'));
        await at.client.mutation(toDocument(bump), {}, { additionalTypenames: ['Todo'] }).toPromise();
        await until(() => expect(at.server.held.map((each) => each.request)).toEqual([2]));
        at.askAgain();
        at.readAgain();
        // The reader's own request (the document cache let go of the key) fails: the ask goes out.
        await until(() => expect(at.server.held.map((each) => each.request)).toEqual([2, 3]));
        at.server.release(3, true);
        await until(() =>
          expect(
            at.server.held.map((each) => each.request),
            at.log.lines.join('\n'),
          ).toEqual([2, 4]),
        );
        at.server.release(4);
        await until(() => expect(at.shown()).toBe('v1#4'));
        await sleep(30);
        expect(at.server.requests, at.log.lines.join('\n')).toBe(4);
      } finally {
        at.end();
      }
    },
    compileLimit(1),
  );
});

describe.each(caches)(
  '%s: the request an ask again leaned on torn down while the key is read again from the cache',
  (_name, cache) => {
    it(
      'the ask is sent then, once, and its answer shows',
      async () => {
        const at = plainScenario(cache);
        try {
          await until(() => expect(at.shown()).toBe('v0#1'));
          // A write the cache keeps the query's result through: nothing is asked by itself.
          await at.client.mutation(toDocument(bump), {}).toPromise();
          at.askAgain();
          await until(() => expect(at.server.held.map((each) => each.request)).toEqual([2]));
          at.askAgain();
          await sleep(30);
          expect(at.server.requests, at.log.lines.join('\n')).toBe(2);
          at.readAgain();
          // Request 2 is cancelled (the fixture's server does not hear of it); the reader reads the cache.
          await until(() =>
            expect(
              at.server.held.map((each) => each.request),
              at.log.lines.join('\n'),
            ).toEqual([2, 3]),
          );
          at.server.release(3);
          await until(() => expect(at.shown()).toBe('v1#3'));
          await sleep(30);
          expect(at.server.requests, at.log.lines.join('\n')).toBe(3);
        } finally {
          at.end();
        }
      },
      compileLimit(1),
    );
  },
);

describe('document cache: a load of the key while its first request is on its way', () => {
  it(
    'shares that request, also when it fails: urql forwards nothing more of a key with no result yet',
    async () => {
      const server = createServer();
      // The first request of this test is held: the fixture holds every request after its first.
      server.requests = 1;
      const client = new Client({
        url: 'http://localhost/graphql',
        exchanges: [cacheExchange, afterCacheExchange(), fetchExchange],
        fetch: server.fetch,
        preferGetMethod: false,
      });
      const log = requestLog(client);
      connect(client);
      const request = createRequest(toDocument(definition.artifact), {});
      const seen: (OperationResult | undefined)[] = [undefined, undefined];
      const readers = [
        pipe(
          client.executeQuery(request, { requestPolicy: 'network-only' }),
          subscribe((result) => void (seen[0] = result)),
        ),
      ];
      try {
        await until(() => expect(server.held.map((each) => each.request)).toEqual([2]));
        readers.push(
          pipe(
            client.executeQuery(request),
            subscribe((result) => void (seen[1] = result)),
          ),
        );
        await sleep(30);
        server.release(2, true);
        await until(() => expect(seen.map((result) => !!result?.error)).toEqual([true, true]));
        await sleep(30);
        expect(server.requests - 1, log.lines.join('\n')).toBe(1);
      } finally {
        for (const each of server.held.splice(0)) each.release();
        log.stop();
        for (const each of readers) each.unsubscribe();
      }
    },
    compileLimit(1),
  );
});
