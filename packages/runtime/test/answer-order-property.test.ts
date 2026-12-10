/**
 * Which answer is new enough (see ledger.ts), against a plain oracle. Random interleavings on
 * one query and variables: refetches (`refetch(live)`), fetches elsewhere (`api.fetch`,
 * `network-only`), mutations (`refetch: false`, or `refetch: ['Todo']`, which asks the
 * mounted reader again), and the server's answers released in any order. The server answers
 * a query from its state when the request arrives (`v<mutations run>#<request>`) and holds
 * the answer until the test releases it. Wherever it ends:
 *
 * - the screen (`live.data`) shows the answer of the request sent last;
 * - every awaited `refetch()` resolved with data at least as new as every mutation this
 *   client had sent before the call (its answer is to a request sent after them).
 *
 * The document cache and Graphcache, each with `afterCacheExchange()` after the cache, as `connect()`
 * lists it; a live query, and a live feed of one page (`refetch(feed)` refreshes its pages:
 * the screen is its page). A fixed seed, so a failure is a case to replay.
 */
import { effect } from '@preact/signals-core';
import { Client, cacheExchange, fetchExchange, type Exchange } from '@urql/core';
import { cacheExchange as graphcache } from '@urql/exchange-graphcache';
import { expect, it } from 'vitest';
import type { CompiledDefinition, CompiledFeedDefinition } from '../src/client.ts';
import type { OperationArtifact } from '../src/index.ts';
import { afterCacheExchange } from '../src/reasons.ts';
import { connect, refetch } from '../src/signals.ts';
import { requestLog } from '../src/testing.ts';
import { sleep } from './framework-views.ts';

const definition: CompiledDefinition = {
  arity: 0,
  artifact: {
    kind: 'query',
    name: 'NewestQuery',
    id: 'newest-query',
    document: 'query NewestQuery { todo { __typename id text } }',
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
    document: 'query NewestPagesQuery($after: String) { todos(after: $after) { __typename id text } }',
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

const bump: OperationArtifact = { kind: 'mutation', name: 'Bump', id: 'bump', document: 'mutation Bump { bump }', typenames: [] };

/** A small generator with a fixed seed (mulberry32). */
function random(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { chance: (p: number) => next() < p, pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]! };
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

it.each(caches)('the screen ends on the answer of the request sent last, and an awaited refetch is as new as the writes before it (%s)', (_name, cache) => property(cache, 'query'), 60_000);

it.each(caches)('a live feed: the screen ends on the answer of the request sent last, and an awaited refetch(feed) is as new as the writes before it (%s)', (_name, cache) => property(cache, 'feed'), 60_000);

async function property(cache: () => Exchange, target: 'query' | 'feed'): Promise<void> {
  const rng = random(20261210);
  for (let run = 0; run < 40; run++) {
    let version = 0;
    let requests = 0;
    const held: { request: number; release: () => void }[] = [];
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [cache(), afterCacheExchange(), fetchExchange],
      preferGetMethod: false,
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { query: string };
        if (body.query.includes('mutation')) {
          version++;
          return Response.json({ data: { bump: true } });
        }
        const request = ++requests;
        const text = `v${version}#${request}`;
        // The first load answers at once; every later one waits for the test.
        if (request > 1) await new Promise<void>((release) => held.push({ request, release }));
        const todo = { __typename: 'Todo', id: 't1', text };
        return Response.json({ data: body.query.includes('todos(') ? { todos: [todo] } : { todo } });
      },
    });
    const log = requestLog(client);
    const api = connect(client);
    const live = target === 'query' ? api.live(definition) : api.live(feedDefinition);
    const shown = () => ('data' in live ? (live.data.peek() as { text: string } | undefined) : (live.pages.peek()[0] as { text: string } | undefined))?.text;
    const stop = effect(() => void ('data' in live ? live.data.value : live.pages.value));
    const replay: string[] = [];
    const failures: string[] = [];
    const pending: Promise<unknown>[] = [];
    let sent = 0;
    const open = new Set<string>();
    const label = <T,>(name: string, promise: Promise<T>) => {
      open.add(name);
      return promise.finally(() => open.delete(name));
    };
    try {
      for (let wait = 0; wait < 50 && !shown(); wait++) await sleep(1);
      expect(shown(), `first load (run ${run})`).toBe('v0#1');
      for (let step = 0; step < 12; step++) {
        const what = rng.pick(['refetch', 'refetch', 'fetch', 'mutate', 'mutate', 'release', 'release', 'flow'] as const);
        replay.push(what);
        if (what === 'refetch') {
          const writes = sent;
          pending.push(label(`refetch@${step}`, refetch(live)).then(() => {
            const got = parse(shown());
            if (!got || got.version < writes) failures.push(`refetch after ${writes} writes resolved showing ${shown()}`);
          }, () => {}));
        } else if (what === 'fetch') {
          pending.push(label(`fetch@${step}`, api.fetch(target === 'query' ? definition : feedPage, { requestPolicy: 'network-only' })).catch(() => {}));
        } else if (what === 'mutate') {
          sent++;
          pending.push(label(`mutate@${step}`, api.mutation(bump, 'bump', {}, { refetch: rng.chance(0.5) ? false : ['Todo'] })).catch(() => {}));
        } else if (what === 'release' && held.length) {
          held.splice(Math.floor(rng.pick([0, 0.5, 0.99]) * held.length), 1)[0]!.release();
        }
        await sleep(rng.pick([0, 1, 3]));
      }
      // Everything answers, in any order, until nothing more is asked.
      for (let rounds = 0; rounds < 200 && (held.length || rounds < 5); rounds++) {
        if (held.length) held.splice(Math.floor(rng.pick([0, 0.5, 0.99]) * held.length), 1)[0]!.release();
        await sleep(2);
      }
      const timeout = sleep(2000).then(() => 'timeout');
      if ((await Promise.race([Promise.all(pending), timeout])) === 'timeout') throw new Error(`never settled: ${[...open].join(', ')} (run ${run}: ${replay.join(' ')}; held ${held.length}, shown ${shown()}) ${log.lines.join(' | ')}`);
      await sleep(5);
      const context = `run ${run}: ${replay.join(' ')}`;
      expect(failures, context).toEqual([]);
      expect(parse(shown())?.request, `the screen shows ${shown()}, the last request was #${requests} (${context})`).toBe(requests);
    } finally {
      for (const each of held.splice(0)) each.release();
      stop();
      live.dispose();
    }
  }
}
