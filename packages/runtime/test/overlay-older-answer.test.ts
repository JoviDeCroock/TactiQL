/**
 * An overlay is let go only by an answer to a request sent after its mutation settled (or
 * one that agrees with it). A mutation with an optimistic value and a `patch` and
 * `refetch: ['Ticket']`, while a request of the mounted query sent before it is still on
 * its way: the server answers the older request first (from before the mutation), then the
 * mutation's re-ask. The screen never shows the value from before the mutation: not the
 * title the optimistic value replaced, not the count the patch wrote.
 *
 * The older request is a fetch elsewhere (`api.fetch`, `network-only`) or the view's own
 * `refetch()`; a second reader mounts while the re-ask is on its way and reads what the older
 * answer left in the cache. Graphcache hands the older answer out with the re-ask's operation
 * (the latest it saw for the key): the overlays ask the ledger (`passedSince`), which
 * `afterCacheExchange()` tells which request each answer answers.
 *
 * Both caches, with `afterCacheExchange()` (as `connect()` lists it; its `superseded` drops an
 * answer that comes after a newer one, not this one, which comes first) and without it (an
 * app's own client). Without it, Graphcache with the view's own `refetch()` lets go of both
 * overlays when the second reader mounts, and both readers show the data from before the
 * mutation: that row is `it.fails`, the case tactiql cannot see without the exchange.
 */
import { effect } from '@preact/signals-core';
import { Client, cacheExchange, fetchExchange, type Exchange } from '@urql/core';
import { cacheExchange as ownGraphcache } from '@urql/exchange-graphcache';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { expect, it } from 'vitest';
import type { CompiledDefinition } from '../src/client.ts';
import type { OperationArtifact } from '../src/index.ts';
import { overlayCount } from '../src/optimistic.ts';
import { afterCacheExchange } from '../src/reasons.ts';
import { connect, refetch } from '../src/signals.ts';
import { requestLog } from '../src/testing.ts';
import { sleep } from './framework-views.ts';
import { until } from './scenarios.ts';

const definition: CompiledDefinition = {
  arity: 0,
  artifact: {
    kind: 'query',
    name: 'TicketQuery',
    id: 'ticket-query',
    document: 'query TicketQuery { ticket { __typename id title commentCount } }',
    typenames: ['Ticket'],
  },
  variables: () => [{}, undefined],
  read: (data) => (data as { ticket: Ticket }).ticket,
};

interface Ticket {
  title: string;
  commentCount: number;
}

const comment: OperationArtifact = {
  kind: 'mutation',
  name: 'CommentMutation',
  id: 'comment',
  document: 'mutation CommentMutation($title: String!) { comment(title: $title) { __typename id title } }',
  typenames: ['Ticket'],
  optimistic: { keys: { Ticket: ['id'] } },
  patch: { keys: {}, typed: { Ticket: { keys: { Ticket: ['id'] } } } },
};

const caches = [
  ['document cache, afterCacheExchange', (): Exchange[] => [cacheExchange, afterCacheExchange()]],
  ['Graphcache, afterCacheExchange', (): Exchange[] => [graphcache(), afterCacheExchange()]],
  ['document cache, no afterCacheExchange', (): Exchange[] => [cacheExchange]],
  // Graphcache's own cacheExchange(): normalizedCache() holds afterCacheExchange().
  ['Graphcache, no afterCacheExchange', (): Exchange[] => [ownGraphcache()]],
] as const;

const cases = caches.flatMap(([name, exchanges]) =>
  (['api.fetch', 'refetch(live)'] as const).map((older) => [name, older, exchanges] as const),
);
const blind = (name: string, by: string) => name === 'Graphcache, no afterCacheExchange' && by === 'refetch(live)';
const title =
  'an older answer that comes first lets go of neither the optimistic value nor the patch (%s, older request: %s)';

it.each(cases.filter(([name, by]) => !blind(name, by)))(title, (name, by, exchanges) =>
  scenario(by, exchanges, name === 'Graphcache, no afterCacheExchange'),
);
it.fails.each(cases.filter(([name, by]) => blind(name, by)))(title, (name, by, exchanges) =>
  scenario(by, exchanges, name === 'Graphcache, no afterCacheExchange'),
);

/** `unordered`: Graphcache without `afterCacheExchange()`, which hands every answer out as the latest request's. */
async function scenario(
  by: 'api.fetch' | 'refetch(live)',
  exchanges: () => readonly Exchange[],
  unordered: boolean,
): Promise<void> {
  const state = { title: 'before', commentCount: 1 };
  const held: { request: number; release: () => void }[] = [];
  let requests = 0;
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: [...exchanges(), fetchExchange],
    preferGetMethod: false,
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { query: string; variables?: { title?: string } };
      if (body.query.includes('mutation')) {
        state.title = body.variables!.title!;
        state.commentCount++;
        return Response.json({ data: { comment: { __typename: 'Ticket', id: 't1', title: state.title } } });
      }
      // The server reads its state when the request arrives, and answers when the test says.
      const request = ++requests;
      const ticket = { __typename: 'Ticket', id: 't1', ...state };
      if (request > 1) await new Promise<void>((release) => held.push({ request, release }));
      return Response.json({ data: { ticket } });
    },
  });
  const log = requestLog(client);
  const api = connect(client);
  const live = api.live(definition);
  const text = () => {
    const ticket = live.data.value as Ticket | undefined;
    return ticket && `${ticket.title} ${ticket.commentCount}`;
  };
  const seen: string[] = [];
  const stop = effect(() => void seen.push(text() ?? '-'));
  try {
    await until(() => expect(text()).toBe('before 1'));
    // A request of the same query sent before the mutation: the server answers it from before.
    const older = (by === 'api.fetch' ? api.fetch(definition, { requestPolicy: 'network-only' }) : refetch(live)).catch(
      () => undefined,
    );
    for (let wait = 0; wait < 50 && held.length < 1; wait++) await sleep(1);
    expect(held.map((each) => each.request)).toEqual([2]);
    seen.length = 0;
    const done = api.mutation(
      comment,
      'comment',
      { title: 'after' },
      {
        optimistic: { id: 't1', title: 'after' },
        patch: { __typename: 'Ticket', id: 't1', commentCount: 2 },
        refetch: ['Ticket'],
      },
    );
    // The mutation's re-ask goes out after it settled.
    for (let wait = 0; wait < 50 && held.length < 2; wait++) await sleep(1);
    await done;
    expect(
      held.map((each) => each.request),
      log.lines.join('\n'),
    ).toEqual([2, 3]);
    expect(text()).toBe('after 2');
    // Oldest first: the answer from before the mutation, then the re-ask's.
    held.shift()!.release();
    await sleep(20);
    expect({ shown: text(), overlays: overlayCount(client) }, log.lines.join('\n')).toEqual({
      shown: 'after 2',
      overlays: 1,
    });
    // Nothing more is asked while the re-ask, sent after the patch, is on its way: not by the
    // mounted view, and not by a fetch from before, whose answer is older than the patch (it
    // shares the re-ask: the older answer that came first left that one on its way). Without
    // `afterCacheExchange()`, Graphcache hands the older answer out as the re-ask's: the re-ask
    // is taken for answered, and the fetch asks for itself.
    expect(log.lines.slice(5), log.lines.join('\n')).toEqual(
      by === 'api.fetch' && unordered ? ['query TicketQuery (stale: patch)'] : [],
    );
    // A second reader mounts while the re-ask is on its way: the cache answers it with what the
    // older answer wrote, which lets go of nothing either (it asks again for itself, the cache's
    // data being older than the patch).
    const second = api.live(definition);
    const secondText = () => {
      const ticket = second.data.value as Ticket | undefined;
      return ticket && `${ticket.title} ${ticket.commentCount}`;
    };
    const stopSecond = effect(() => void seen.push(secondText() ?? '-'));
    try {
      await sleep(20);
      expect({ shown: text(), second: secondText(), overlays: overlayCount(client) }, log.lines.join('\n')).toEqual({
        shown: 'after 2',
        second: 'after 2',
        overlays: 1,
      });
      while (held.length) {
        held.shift()!.release();
        await sleep(20);
      }
      await until(() => expect(overlayCount(client)).toBe(0));
      await sleep(20);
      expect({ shown: text(), second: secondText() }).toEqual({ shown: 'after 2', second: 'after 2' });
      expect(await Promise.race([older.then(() => 'resolved'), sleep(500).then(() => 'pending')])).toBe('resolved');
      expect(
        seen.filter((each) => each !== '-' && each !== 'after 2'),
        log.lines.join('\n'),
      ).toEqual([]);
    } finally {
      stopSecond();
      second.dispose();
    }
  } finally {
    for (const each of held.splice(0)) each.release();
    stop();
    live.dispose();
  }
}
