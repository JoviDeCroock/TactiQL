/**
 * On its own `cacheExchange()`, without `afterCacheExchange()`, Graphcache hands every answer out
 * with the latest operation it saw for the query and variables: with two requests of it on their
 * way at once (a refetch from before a mutation, and the mutation's re-ask), nothing after the
 * cache can tell which request an answer is for. Development says so once, naming the line to change, when an
 * answer comes out with an operation that was answered already. Not through `normalizedCache()`,
 * and not with the document cache, which hands each answer out with its own request's operation.
 */
import { effect } from '@preact/signals-core';
import { Client, cacheExchange, fetchExchange, type Exchange } from '@urql/core';
import { cacheExchange as ownGraphcache } from '@urql/exchange-graphcache';
import { normalizedCache } from '../src/graphcache.ts';
import { afterEach, expect, it, vi } from 'vitest';
import type { CompiledDefinition } from '../src/client.ts';
import type { OperationArtifact } from '../src/index.ts';
import { installMutations } from '../src/mutations.ts';
import { connect, refetch } from '../src/signals.ts';
import { sleep } from './framework-views.ts';

// Mutations built by hand, not by the compiler, which would install the store of mutations where they are.
installMutations();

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

const SAID = 'came out of the cache under the operation of a request answered already';

afterEach(() => void vi.restoreAllMocks());

it.each([
  ["Graphcache's own cacheExchange(), no afterCacheExchange", (): Exchange[] => [ownGraphcache()], 1],
  ['normalizedCache()', (): Exchange[] => [normalizedCache()], 0],
  ['document cache, no afterCacheExchange', (): Exchange[] => [cacheExchange], 0],
] as const)(
  'an answer handed out as a request answered already says to put normalizedCache() in place of the cache (%s: said %i times)',
  async (_name, exchanges, said) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let version = 0;
    let requests = 0;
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
        if (++requests > 1) await new Promise<void>((release) => held.push(release));
        return Response.json({ data: { todo: { __typename: 'Todo', id: 't1', text } } });
      },
    });
    const api = connect(client);
    const live = api.live(definition);
    const stop = effect(() => void live.data.value);
    try {
      for (let wait = 0; wait < 50 && !live.data.peek(); wait++) await sleep(1);
      // A refetch from before the mutation, then the mutation's re-ask: two on their way at once.
      const older = refetch(live).catch(() => undefined);
      await api.mutation(bump, 'bump', {}, { refetch: ['Todo'] });
      for (let wait = 0; wait < 50 && held.length < 2; wait++) await sleep(1);
      expect(held).toHaveLength(2);
      // The older answer first, then the re-ask's.
      while (held.length) {
        held.shift()!();
        await sleep(10);
      }
      await older;
      expect(warn.mock.calls.filter(([message]) => String(message).includes(SAID))).toHaveLength(said);
      if (said)
        expect(String(warn.mock.calls.find(([message]) => String(message).includes(SAID))![0])).toContain(
          "on Graphcache, normalizedCache from '@tactiql/runtime/graphcache' in place of its cacheExchange",
        );
      if (said)
        expect(String(warn.mock.calls.find(([message]) => String(message).includes(SAID))![0])).toMatch(
          /^tactiql: the user can see data from before the mutation/,
        );
    } finally {
      for (const release of held.splice(0)) release();
      stop();
      live.dispose();
    }
  },
);
