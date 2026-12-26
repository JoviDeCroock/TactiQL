/**
 * An asynchronous exchange between Graphcache and fetch (urql's `mapExchange` with an async
 * `onOperation`: a token read from storage; urql's persisted exchange hashes asynchronously
 * too). `afterCacheExchange()` sits right after the cache: it sees what the cache forwards
 * as it does, so a re-ask the cache forwards is never taken for a dropped one while the async
 * exchange holds it.
 */
import { Client, fetchExchange, gql, mapExchange, type Exchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { describe, expect, it } from 'vitest';
import { connect, type CompiledDefinition } from '../src/client.ts';
import { afterCacheExchange } from '../src/index.ts';
import { requestLog } from '../src/testing.ts';
import { until } from './scenarios.ts';

const M = gql`mutation M { addUser { __typename id name } }`;
const P = gql`query P { viewer { __typename id } }`;
const viewerOfK: CompiledDefinition = {
  arity: 0,
  artifact: {
    kind: 'query',
    id: 'K',
    name: 'K',
    document: 'query K { viewer { __typename id name friends { __typename id name } } }',
    typenames: ['User'],
  },
  variables: () => [{}, undefined],
  read: (data) => (data as { viewer: unknown }).viewer,
};
type State = { data: unknown; loading: boolean };

function setup(exchanges: (cache: Exchange) => Exchange[]) {
  const sent: string[] = [];
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: exchanges(graphcache()),
    preferGetMethod: false,
    fetch: async (_url, init) => {
      const { operationName } = JSON.parse(String(init?.body)) as { operationName: string };
      sent.push(operationName);
      if (operationName === 'M')
        return Response.json({ data: { addUser: { __typename: 'User', id: 'new', name: 'New' } } });
      if (operationName === 'P') return Response.json({ data: { viewer: { __typename: 'User', id: '1' } } });
      return Response.json({ data: { viewer: { __typename: 'User', id: '1', name: 'Ada', friends: [] } } });
    },
  });
  return { client, sent };
}

/** An exchange that holds each operation for a task before it passes it on. */
const later = () =>
  mapExchange({
    onOperation: async (operation) => (await new Promise((resolve) => setTimeout(resolve, 0)), operation),
  });

describe.each([
  ['synchronous exchanges', (cache: Exchange) => [cache, afterCacheExchange(), fetchExchange]],
  [
    'an async mapExchange between Graphcache and fetch',
    (cache: Exchange) => [cache, afterCacheExchange(), later(), fetchExchange],
  ],
] as const)('%s', (_name, exchanges) => {
  it('a mutation that returns a new object (Graphcache asks K again and forwards it): K is sent once', async () => {
    const { client, sent } = setup(exchanges as (cache: Exchange) => Exchange[]);
    const log = requestLog(client);
    const states: State[] = [];
    const stop = connect(client).watch(viewerOfK, (state: State) => states.push(state));
    try {
      await until(() => expect(states.at(-1)?.loading).toBe(false));
      await client.mutation(M, {}).toPromise();
      await until(() => expect(sent).toEqual(['K', 'M', 'K']));
      await until(() => expect(log.every((entry) => entry.outcome)).toBe(true));
      expect(sent).toEqual(['K', 'M', 'K']);
      expect(log.some((entry) => entry.cause?.name === 'dropped')).toBe(false);
    } finally {
      stop();
      log.stop();
    }
  });

  it("another query's answer writes what K reads, and the cache answers K: nothing more is sent", async () => {
    const { client, sent } = setup(exchanges as (cache: Exchange) => Exchange[]);
    const log = requestLog(client);
    const states: State[] = [];
    const stop = connect(client).watch(viewerOfK, (state: State) => states.push(state));
    try {
      await until(() => expect(states.at(-1)?.loading).toBe(false));
      await client.query(P, {}, { requestPolicy: 'network-only' }).toPromise();
      await until(() => expect(log.every((entry) => entry.outcome)).toBe(true));
      expect(sent).toEqual(['K', 'P']);
    } finally {
      stop();
      log.stop();
    }
  });
});
