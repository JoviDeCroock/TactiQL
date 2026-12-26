/**
 * Upstream reproduction, urql only (no TactiQL): @urql/core 6.0.4 with
 * @urql/exchange-graphcache 9.0.3. Lift it as is into an issue.
 *
 * K reads `viewer { id name }` and is answered (user 1). Q reads `viewer { id }` and its
 * answer moves `viewer` to user 2, whose `name` the cache lacks. Graphcache asks K again by
 * itself (K depends on `Query.viewer`); the read misses, and since K was asked in the pass
 * of a query's answer (its loop guard), the miss is neither answered nor forwarded. urql
 * handed K's last result out again as `stale: true` when that ask passed, so K's reader
 * waits for good: no request is sent, and nothing else comes.
 *
 * This test pins that behaviour: when it fails, upstream changed it (TactiQL asks K itself
 * meanwhile, see reasons.ts `dropped`).
 */
import { Client, fetchExchange, gql, type OperationResult } from '@urql/core';
import { normalizedCache as cacheExchange } from '../src/graphcache.ts';
import { pipe, subscribe } from 'wonka';
import { expect, it } from 'vitest';

const K = gql`query K { viewer { __typename id name } }`;
const Q = gql`query Q { viewer { __typename id } }`;

it("Graphcache's own ask of a query that misses in the pass of another query's answer is dropped: its reader stays stale", async () => {
  const sent: string[] = [];
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: [cacheExchange(), fetchExchange],
    preferGetMethod: false,
    fetch: async (_url, init) => {
      const { operationName } = JSON.parse(String(init?.body)) as { operationName: string };
      sent.push(operationName);
      return operationName === 'K'
        ? Response.json({ data: { viewer: { __typename: 'User', id: '1', name: 'Ada' } } })
        : Response.json({ data: { viewer: { __typename: 'User', id: '2' } } });
    },
  });
  // Copies: urql hands the same result object out again, marked stale in place.
  const results: Pick<OperationResult, 'stale' | 'data'>[] = [];
  const reader = pipe(
    client.query(K, {}),
    subscribe((result) => results.push({ stale: result.stale, data: result.data })),
  );
  while (!results.length) await new Promise((resolve) => setTimeout(resolve, 2));
  expect(results.map((result) => [result.stale, result.data])).toEqual([
    [false, { viewer: { __typename: 'User', id: '1', name: 'Ada' } }],
  ]);

  await client.query(Q, {}, { requestPolicy: 'network-only' }).toPromise();
  // Nothing more comes (the time is only for the check that nothing does).
  await new Promise((resolve) => setTimeout(resolve, 50));

  // Expected: K asked again (sent ['K', 'Q', 'K']) and its reader answered. Received:
  expect(sent).toEqual(['K', 'Q']);
  expect(results.map((result) => result.stale)).toEqual([false, true]);
  reader.unsubscribe();
});
