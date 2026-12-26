/**
 * A first load (`cache-first`, a miss) is on its way when a mutation settles; then a
 * `network-only` ask of the same query (`api.fetch()`, `refetch(live)`). urql forwards no query
 * of a key it has on its way, so the ask is dropped and the first load's answer is the only
 * one coming, from a request sent before the mutation. The ask is sent all the same (see
 * ledger.ts `ensure`): it resolves with data from after the mutation, and does not wait for
 * good. Both caches, with `afterCacheExchange()` and without. Graphcache without the exchange
 * hands the first load's answer out under the ask's operation (the latest it saw for the
 * query): nothing after the cache can tell it from the ask's, and it is taken for it. Those
 * rows are `it.fails`: the case tactiql cannot see without the exchange (development says so,
 * see answer-unordered-warning.test.ts).
 */
import { effect } from '@preact/signals-core';
import { Client, cacheExchange, fetchExchange, type Exchange } from '@urql/core';
import { cacheExchange as ownGraphcache } from '@urql/exchange-graphcache';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { expect, it } from 'vitest';
import type { CompiledDefinition } from '../src/client.ts';
import type { OperationArtifact } from '../src/index.ts';
import { afterCacheExchange } from '../src/reasons.ts';
import { connect, refetch } from '../src/signals.ts';
import { requestLog } from '../src/testing.ts';
import { sleep } from './framework-views.ts';

const definition: CompiledDefinition = {
  arity: 0,
  artifact: {
    kind: 'query',
    name: 'TodoQuery',
    id: 'todo-query',
    document: 'query TodoQuery { todo { __typename id text } }',
    typenames: ['Todo'],
  },
  variables: () => [{}, undefined],
  read: (data) => (data as { todo: { text: string } }).todo,
};

const bump: OperationArtifact = {
  kind: 'mutation',
  name: 'Bump',
  id: 'bump',
  document: 'mutation Bump { bump }',
  typenames: [],
};

const caches = [
  ['document cache', (): Exchange[] => [cacheExchange]],
  ['document cache, afterCacheExchange', (): Exchange[] => [cacheExchange, afterCacheExchange()]],
  // Graphcache's own cacheExchange(): tactiql cannot see what it forwards (normalizedCache() holds afterCacheExchange()).
  ['Graphcache', (): Exchange[] => [ownGraphcache()]],
  ['Graphcache, afterCacheExchange', (): Exchange[] => [graphcache(), afterCacheExchange()]],
] as const;

const cases = caches.flatMap(([name, exchanges]) =>
  (['api.fetch', 'refetch(live)'] as const).map((by) => [name, by, exchanges] as const),
);
const title =
  'a network-only ask after a mutation, while a first load from before it is on its way, resolves with data from after it (%s, %s)';
const blind = (name: string) => name === 'Graphcache';

it.each(cases.filter(([name]) => !blind(name)))(title, (_name, by, exchanges) => scenario(by, exchanges));
it.fails.each(cases.filter(([name]) => blind(name)))(title, (_name, by, exchanges) => scenario(by, exchanges));

async function scenario(by: 'api.fetch' | 'refetch(live)', exchanges: () => readonly Exchange[]): Promise<void> {
  let version = 0;
  const held: (() => void)[] = [];
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: [...exchanges(), fetchExchange],
    preferGetMethod: false,
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { query: string };
      if (body.query.includes('mutation')) {
        version++;
        return Response.json({ data: { bump: true } });
      }
      const text = `v${version}`;
      await new Promise<void>((release) => held.push(release));
      return Response.json({ data: { todo: { __typename: 'Todo', id: 't1', text } } });
    },
  });
  const log = requestLog(client);
  const api = connect(client);
  const live = api.live(definition);
  const stop = effect(() => void live.data.value);
  try {
    for (let wait = 0; wait < 50 && held.length < 1; wait++) await sleep(1);
    expect(held, 'the first load is on its way').toHaveLength(1);
    await api.mutation(bump, 'bump', {}, { refetch: false });
    const asked: Promise<string | undefined> =
      by === 'api.fetch'
        ? api.fetch(definition, { requestPolicy: 'network-only' }).then((todo) => (todo as { text: string }).text)
        : refetch(live).then(() => (live.data.peek() as { text: string } | undefined)?.text);
    for (let rounds = 0; rounds < 20; rounds++) {
      for (const release of held.splice(0)) release();
      await sleep(5);
    }
    const outcome = await Promise.race([asked, sleep(1000).then(() => 'still waiting')]);
    expect(outcome, log.lines.join('\n')).toBe('v1');
  } finally {
    for (const release of held.splice(0)) release();
    stop();
    live.dispose();
  }
}
