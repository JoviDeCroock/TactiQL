import { Client, createRequest, fetchExchange, type Operation } from '@urql/core';
import { describe, expect, it } from 'vitest';
import { createBindings, type UrqlHooks } from '../src/bindings.ts';
import { toDocument, type OperationArtifact } from '../src/index.ts';

const artifact: OperationArtifact = {
  kind: 'query',
  name: 'TodoQuery',
  id: 'a'.repeat(64),
  document: 'query TodoQuery($detailed: Boolean!) { todo { text author @include(if: $detailed) { name } } }',
};

/** A client that answers every query after a tick, like a network would. */
function client(): Client {
  return new Client({
    url: 'http://localhost/graphql',
    exchanges: [fetchExchange],
    fetch: async () => new Response(JSON.stringify({ data: { todo: { text: 'x' } } }), { headers: { 'content-type': 'application/json' } }),
  });
}

/** Hooks that answer with a fixed result, whatever the variables: what a binding that keeps previous data does. */
function hooksReturning(operation: Partial<Operation> | undefined, data: unknown, urql: Client): UrqlHooks {
  return {
    useClient: () => urql,
    useQuery: () => [{ data, operation: operation as Operation | undefined }],
    useState: (initial) => [initial(), () => {}],
    useEffect: () => {},
  };
}

describe('startQuery', () => {
  it('returns data that belongs to the current variables', () => {
    const { key } = createRequest(toDocument(artifact), { detailed: true });
    const data = { todo: { text: 'x', author: { name: 'Ada' } } };
    const { startQuery } = createBindings(hooksReturning({ key }, data, client()));
    expect(startQuery(artifact, { detailed: true })).toEqual(data);
  });

  it('suspends instead of returning the result of earlier variables', async () => {
    // The result on hand was fetched with `detailed: false` and has no author.
    const { key } = createRequest(toDocument(artifact), { detailed: false });
    const { startQuery } = createBindings(hooksReturning({ key }, { todo: { text: 'x' } }, client()));

    let thrown: unknown;
    try {
      startQuery(artifact, { detailed: true });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Promise);
    // The same request suspends on the same promise, and it settles.
    let again: unknown;
    try {
      startQuery(artifact, { detailed: true });
    } catch (error) {
      again = error;
    }
    expect(again).toBe(thrown);
    await thrown;
  });
});

describe('stripped documents', () => {
  it('says that ids-only artifacts need a production build', () => {
    expect(() => toDocument({ kind: 'query', name: 'ViewerQuery', id: 'b'.repeat(64) })).toThrow(/only works in\s+production builds/);
  });
});
