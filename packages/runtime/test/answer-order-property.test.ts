/**
 * Which answer is new enough (see ledger.ts), against a plain oracle. Random interleavings on
 * one query and variables: refetches (`refetch(live)`), fetches elsewhere (`api.fetch`,
 * `network-only`), mutations (`refetch: false`, or `refetch: ['Todo']`, which asks the
 * mounted reader again; one with a `patch` of `Todo.done`, which makes a fetch's answer from
 * before it older than the patch), and the server's answers released in any order. The
 * server answers a query from its state when the request arrives (`v<mutations run>#<request>`)
 * and holds the answer until the test releases it. Wherever it ends:
 *
 * - the screen (`live.data`) shows the answer of the request sent last;
 * - every awaited `refetch()` resolved with data at least as new as every mutation this
 *   client had sent before the call (its answer is to a request sent after them), and every
 *   `api.fetch()` as new as every mutation settled before the call;
 * - a fetch whose answer is older than a patch asks again (`stale: patch`) only when no
 *   request sent after the latest mutation settled is on its way: an older answer that came
 *   first leaves the newer request on its way, to be shared.
 *
 * The document cache and Graphcache, each with `afterCacheExchange()` after the cache, as `connect()`
 * lists it; a live query, and a live feed of one page (`refetch(feed)` refreshes its pages:
 * the screen is its page). A fixed seed, so a failure is a case to replay.
 */
import { effect } from '@preact/signals-core';
import { Client, cacheExchange, fetchExchange, type Exchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { pipe, subscribe } from 'wonka';
import { expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { CompiledDefinition, CompiledFeedDefinition } from '../src/client.ts';
import type { OperationArtifact } from '../src/index.ts';
import { afterCacheExchange, tagOf } from '../src/reasons.ts';
import { connect, refetch } from '../src/signals.ts';
import { requestLog } from '../src/testing.ts';
import { sleep } from './framework-views.ts';

const definition: CompiledDefinition = {
  arity: 0,
  artifact: {
    kind: 'query',
    name: 'NewestQuery',
    id: 'newest-query',
    document: 'query NewestQuery { todo { __typename id text done } }',
    typenames: ['Todo'],
  },
  variables: () => [{}, undefined],
  read: (data) => (data as { todo: { text: string } }).todo,
};

/** A feed of one page of the same todo: the screen is its page. */
const feedDefinition: CompiledFeedDefinition = {
  arity: 0,
  artifact: {
    kind: 'query',
    name: 'NewestPagesQuery',
    id: 'newest-pages-query',
    document: 'query NewestPagesQuery($after: String) { todos(after: $after) { __typename id text done } }',
    typenames: ['Todo'],
  },
  variables: (param) => [{ after: param ?? null }, param ?? null],
  read: (data) => (data as { todos: { text: string }[] }).todos[0],
  next: () => null,
  pages: true,
};

/** The feed's page fetched elsewhere: the same request. */
const feedPage: CompiledDefinition = {
  arity: 0,
  artifact: feedDefinition.artifact,
  variables: () => [{ after: null }, undefined],
  read: (data) => data,
};

const bump: OperationArtifact = {
  kind: 'mutation',
  name: 'Bump',
  id: 'bump',
  document: 'mutation Bump { bump }',
  typenames: [],
};

/** Marks the todo done, with a `patch` of `Todo.done`: a fetch's answer from before it is older than the patch. */
const mark: OperationArtifact = {
  kind: 'mutation',
  name: 'Mark',
  id: 'mark',
  document: 'mutation Mark { mark { __typename id } }',
  typenames: ['Todo'],
  patch: { keys: {}, typed: { Todo: { keys: { Todo: ['id'] } } } },
};

/** A small generator with a fixed seed (mulberry32). */
function random(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (p: number) => next() < p,
    pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!,
  };
}

/** `v3#7`: the state after three mutations, as request 7 found it. */
const parse = (text: string | undefined) => {
  const match = /^v(\d+)#(\d+)$/.exec(text ?? '');
  return match ? { version: Number(match[1]), request: Number(match[2]) } : undefined;
};

const caches = [
  ['document cache', (): Exchange => cacheExchange],
  ['Graphcache', (): Exchange => graphcache({ keys: { Todo: (todo) => String(todo.id) } })],
] as const;

it.each(caches)(
  'the screen ends on the answer of the request sent last, and an awaited refetch is as new as the writes before it (%s)',
  (_name, cache) => property(cache, 'query'),
  compileLimit(2),
);

it.each(caches)(
  'a live feed: the screen ends on the answer of the request sent last, and an awaited refetch(feed) is as new as the writes before it (%s)',
  (_name, cache) => property(cache, 'feed'),
  compileLimit(2),
);

async function property(cache: () => Exchange, target: 'query' | 'feed'): Promise<void> {
  const rng = random(20261210);
  for (let run = 0; run < 40; run++) {
    let version = 0;
    let marks = 0;
    let requests = 0;
    const held: { request: number; release: () => void }[] = [];
    const released = new Set<number>();
    const releaseOne = () => {
      const [one] = held.splice(Math.floor(rng.pick([0, 0.5, 0.99]) * held.length), 1);
      released.add(one!.request);
      one!.release();
    };
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [cache(), afterCacheExchange(), fetchExchange],
      preferGetMethod: false,
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { query: string };
        if (body.query.includes('mutation')) {
          version++;
          if (!body.query.includes('Mark')) return Response.json({ data: { bump: true } });
          marks++;
          return Response.json({ data: { mark: { __typename: 'Todo', id: 't1' } } });
        }
        const request = ++requests;
        const text = `v${version}#${request}`;
        const done = marks > 0;
        // The first load answers at once; every later one waits for the test.
        if (request > 1) await new Promise<void>((release) => held.push({ request, release }));
        const todo = { __typename: 'Todo', id: 't1', text, done };
        return Response.json({ data: body.query.includes('todos(') ? { todos: [todo] } : { todo } });
      },
    });
    const log = requestLog(client);
    // The requests that go to the network, in the order they are sent (after the first load,
    // request #n is the (n-1)th of them): with the mutations settled when each was sent.
    let settled = 0;
    const forwarded: { request: number; settled: number }[] = [];
    const failures: string[] = [];
    const watching = pipe(
      client.operations$,
      subscribe((operation) => {
        if (operation.kind !== 'query' || operation.context.requestPolicy !== 'network-only') return;
        const request = forwarded.length + 2;
        const own = tagOf(operation);
        if (own?.reason === 'stale' && own.cause?.name === 'patch' && settled > 0) {
          const covering = forwarded.find((each) => each.settled === settled && !released.has(each.request));
          if (covering)
            failures.push(
              `#${request} asked again (stale: patch) while #${covering.request}, sent after the latest mutation settled, was on its way`,
            );
        }
        forwarded.push({ request, settled });
      }),
    );
    const api = connect(client);
    const live = target === 'query' ? api.live(definition) : api.live(feedDefinition);
    const shown = () =>
      ('data' in live
        ? (live.data.peek() as { text: string } | undefined)
        : (live.pages.peek()[0] as { text: string } | undefined)
      )?.text;
    const stop = effect(() => void ('data' in live ? live.data.value : live.pages.value));
    const replay: string[] = [];
    const pending: Promise<unknown>[] = [];
    let sent = 0;
    const open = new Set<string>();
    const label = <T>(name: string, promise: Promise<T>) => {
      open.add(name);
      return promise.finally(() => open.delete(name));
    };
    try {
      for (let wait = 0; wait < 50 && !shown(); wait++) await sleep(1);
      expect(shown(), `first load (run ${run})`).toBe('v0#1');
      for (let step = 0; step < 12; step++) {
        const what = rng.pick([
          'refetch',
          'refetch',
          'fetch',
          'fetch',
          'mutate',
          'mark',
          'release',
          'release',
          'flow',
        ] as const);
        replay.push(what);
        if (what === 'refetch') {
          const writes = sent;
          pending.push(
            label(`refetch@${step}`, refetch(live)).then(
              () => {
                const got = parse(shown());
                if (!got || got.version < writes)
                  failures.push(`refetch after ${writes} writes resolved showing ${shown()}`);
              },
              () => {},
            ),
          );
        } else if (what === 'fetch') {
          const writes = settled;
          pending.push(
            label(
              `fetch@${step}`,
              api.fetch(target === 'query' ? definition : feedPage, { requestPolicy: 'network-only' }),
            ).then(
              (answer) => {
                const text = (
                  target === 'query'
                    ? (answer as { text: string })
                    : (answer as { todos: { text: string }[] }).todos[0]!
                ).text;
                const got = parse(text);
                if (!got || got.version < writes)
                  failures.push(`fetch after ${writes} settled writes resolved with ${text}`);
              },
              () => {},
            ),
          );
        } else if (what === 'mutate' || what === 'mark') {
          sent++;
          const refetchOption = rng.chance(0.5) ? false : ['Todo'];
          const running =
            what === 'mark'
              ? api.mutation(
                  mark,
                  'mark',
                  {},
                  { patch: { __typename: 'Todo', id: 't1', done: true }, refetch: refetchOption },
                )
              : api.mutation(bump, 'bump', {}, { refetch: refetchOption });
          pending.push(
            label(`${what}@${step}`, running)
              .catch(() => {})
              .finally(() => settled++),
          );
        } else if (what === 'release' && held.length) {
          releaseOne();
        }
        await sleep(rng.pick([0, 1, 3]));
      }
      // Everything answers, in any order, until nothing more is asked.
      for (let rounds = 0; rounds < 200 && (held.length || rounds < 5); rounds++) {
        if (held.length) releaseOne();
        await sleep(2);
      }
      const timeout = sleep(2000).then(() => 'timeout');
      if ((await Promise.race([Promise.all(pending), timeout])) === 'timeout')
        throw new Error(
          `never settled: ${[...open].join(', ')} (run ${run}: ${replay.join(' ')}; held ${held.length}, shown ${shown()}) ${log.lines.join(' | ')}`,
        );
      await sleep(5);
      const context = `run ${run}: ${replay.join(' ')}`;
      expect(failures, context).toEqual([]);
      // Each request the server got was sent as one of these (the oracle's numbering holds).
      expect(forwarded.length + 1, context).toBe(requests);
      expect(
        parse(shown())?.request,
        `the screen shows ${shown()}, the last request was #${requests} (${context})`,
      ).toBe(requests);
    } finally {
      for (const each of held.splice(0)) each.release();
      watching.unsubscribe();
      stop();
      live.dispose();
    }
  }
}
