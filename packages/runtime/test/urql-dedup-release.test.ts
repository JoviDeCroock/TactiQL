/**
 * Upstream behaviour, urql only (no TactiQL): @urql/core 6.0.4. Lift it as is into an issue.
 *
 * urql forwards no query of a key it has on its way: a `network-only` `reexecuteOperation`
 * of that key is queued and then dropped, so it is never sent. A `reexecuteOperation` of
 * the key with another policy while it is on its way forwards nothing either, but urql lets
 * go of the key: the `network-only` one after it is sent.
 *
 * TactiQL leans on both (ledger.ts `forward`): a mutation's re-ask, asked while a request of
 * the query from before the mutation is on its way, would never be sent, and is sent by
 * asking for the key once with `cache-first` first. When this test fails, urql changed
 * either: see what `forward` needs then (a re-ask that urql sends by itself makes it moot;
 * one it still drops needs another way out).
 */
import {
  Client,
  cacheExchange,
  createRequest,
  fetchExchange,
  gql,
  type Operation,
  type RequestPolicy,
} from '@urql/core';
import { pipe, subscribe } from 'wonka';
import { expect, it } from 'vitest';

const K = gql`query K { todo { __typename id text } }`;

it('a network-only reexecute of a key on its way is dropped; one with another policy before it lets urql send it', async () => {
  const held: (() => void)[] = [];
  let requests = 0;
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: [cacheExchange, fetchExchange],
    preferGetMethod: false,
    fetch: async () => {
      // The first load answers at once; the others wait until the end of the test.
      if (++requests > 1) await new Promise<void>((release) => held.push(release));
      return Response.json({ data: { todo: { __typename: 'Todo', id: '1', text: `#${requests}` } } });
    },
  });
  // What urql forwards to its exchanges, by policy.
  const forwarded: RequestPolicy[] = [];
  const watching = pipe(
    client.operations$,
    subscribe((operation: Operation) => {
      if (operation.kind === 'query') forwarded.push(operation.context.requestPolicy);
    }),
  );
  const request = createRequest(K, {});
  const ask = (requestPolicy: RequestPolicy) =>
    client.reexecuteOperation(client.createRequestOperation('query', request, { requestPolicy }));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  const reader = pipe(
    client.query(K, {}),
    subscribe(() => {}),
  );
  try {
    while (requests < 1) await settle();
    await settle();
    expect(forwarded).toEqual(['cache-first']);

    // Two requests on their way (urql hands the first answer out again as stale as the first
    // is sent, which lets go of the key once): the key is on its way now.
    ask('network-only');
    await settle();
    ask('network-only');
    await settle();
    expect({ forwarded, requests }).toEqual({
      forwarded: ['cache-first', 'network-only', 'network-only'],
      requests: 3,
    });

    // Expected: sent (it asks the network). Received: dropped.
    ask('network-only');
    await settle();
    expect({ forwarded, requests }, 'urql now sends a network-only reexecute of a key on its way').toEqual({
      forwarded: ['cache-first', 'network-only', 'network-only'],
      requests: 3,
    });

    // Another policy forwards nothing, and lets go of the key: the network-only after it is sent.
    ask('cache-first');
    await settle();
    expect(forwarded, 'urql now forwards a cache-first reexecute of a key on its way').toEqual([
      'cache-first',
      'network-only',
      'network-only',
    ]);
    ask('network-only');
    await settle();
    expect(
      { forwarded, requests },
      'urql no longer lets go of a key on its way when it is asked for with another policy',
    ).toEqual({
      forwarded: ['cache-first', 'network-only', 'network-only', 'network-only'],
      requests: 4,
    });
  } finally {
    for (const release of held.splice(0)) release();
    reader.unsubscribe();
    watching.unsubscribe();
  }
});
