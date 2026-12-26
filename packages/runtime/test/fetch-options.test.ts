/**
 * `context.fetchOptions` is the app's: tactiql never replaces or wraps it. The client's
 * `fetchOptions` is an object the app configured, and an exchange of the app spreads it to
 * add a header, as code written against that object does: a query tactiql sends goes out with
 * the client's credentials and headers, as one urql sends alone does.
 */
import { Client, cacheExchange, fetchExchange, gql, makeOperation, mapExchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { describe, expect, it } from 'vitest';
import { connect, type CompiledDefinition } from '../src/client.ts';
import { afterCacheExchange } from '../src/index.ts';

const K = gql`query K { viewer { __typename id name } }`;
const M = gql`mutation M { rename { __typename id name } }`;
const viewerOfK: CompiledDefinition = {
  arity: 0,
  artifact: {
    kind: 'query',
    id: 'K',
    name: 'K',
    document: 'query K { viewer { __typename id name } }',
    typenames: ['User'],
  },
  variables: () => [{}, undefined],
  read: (data) => (data as { viewer: unknown }).viewer,
};

describe.each([
  ['document cache', () => cacheExchange],
  ['Graphcache', () => graphcache()],
] as const)('%s', (_name, cache) => {
  function setup() {
    const seen: { operation: string; authorization: string | null; trace: string | null; credentials: unknown }[] = [];
    // The app's exchange: it knows the client's fetchOptions is the object it configured.
    const trace = mapExchange({
      onOperation(operation) {
        const given = operation.context.fetchOptions as RequestInit | undefined;
        return makeOperation(operation.kind, operation, {
          ...operation.context,
          fetchOptions: {
            ...given,
            headers: { ...(given?.headers as Record<string, string> | undefined), 'x-trace': '1' },
          },
        });
      },
    });
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [cache(), afterCacheExchange(), trace, fetchExchange],
      preferGetMethod: false,
      fetchOptions: { credentials: 'include', headers: { authorization: 'Bearer token' } },
      fetch: async (_url, init) => {
        const { operationName } = JSON.parse(String(init?.body)) as { operationName: string };
        const headers = new Headers(init?.headers);
        seen.push({
          operation: operationName,
          authorization: headers.get('authorization'),
          trace: headers.get('x-trace'),
          credentials: init?.credentials,
        });
        return Response.json({
          data:
            operationName === 'M'
              ? { rename: { __typename: 'User', id: '1', name: 'B' } }
              : { viewer: { __typename: 'User', id: '1', name: 'A' } },
        });
      },
    });
    return { client, seen };
  }
  const both = [
    { operation: 'K', authorization: 'Bearer token', trace: '1', credentials: 'include' },
    { operation: 'M', authorization: 'Bearer token', trace: '1', credentials: 'include' },
  ];

  it("urql alone: a query and a mutation go out with the client's credentials and authorization, and the trace header", async () => {
    const { client, seen } = setup();
    await client.query(K, {}).toPromise();
    await client.mutation(M, {}).toPromise();
    expect(seen).toEqual(both);
  });

  it('the same client through tactiql (api.fetch): the query goes out with them too, and its fetchOptions is the object', async () => {
    const { client, seen } = setup();
    const api = connect(client);
    const options: unknown[] = [];
    const listening = client.subscribeToDebugTarget?.((event) => {
      if (event.type === 'fetchRequest') options.push(event.operation.context.fetchOptions);
    });
    await api.fetch(viewerOfK);
    await client.mutation(M, {}).toPromise();
    listening?.unsubscribe();
    expect(seen).toEqual(both);
    expect(options.map((given) => typeof given)).toEqual(['object', 'object']);
  });
});
