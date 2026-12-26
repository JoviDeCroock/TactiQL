import { Client, cacheExchange, createRequest, fetchExchange, type Operation } from '@urql/core';
import { describe, expect, it } from 'vitest';
import { createBindings, type UrqlHooks } from '../src/bindings.ts';
import { toDocument, type OperationArtifact } from '../src/index.ts';

const artifact: OperationArtifact = {
  kind: 'query',
  name: 'TodoQuery',
  id: 'a'.repeat(64),
  document: 'query TodoQuery($detailed: Boolean!) { todo { text author @include(if: $detailed) { name } } }',
};

/**
 * A client that answers every query after a tick, like a network would. With a cache: a
 * client without one has the call site hold its results instead of urql's hook.
 */
function client(): Client {
  return new Client({
    url: 'http://localhost/graphql',
    exchanges: [cacheExchange, fetchExchange],
    fetch: async () =>
      new Response(JSON.stringify({ data: { todo: { text: 'x' } } }), {
        headers: { 'content-type': 'application/json' },
      }),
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
  it('says that ids-only artifacts need NODE_ENV=production, which NODE_ENV it saw, and the fixes', () => {
    const artifact = { kind: 'query' as const, name: 'ViewerQuery', id: 'b'.repeat(64) };
    const previous = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'development';
      expect(() => toDocument(artifact)).toThrow(
        'tactiql: ViewerQuery was compiled without its document (persisted.stripDocuments), which only works where NODE_ENV is ' +
          '"production", and NODE_ENV is "development" here. Run it with NODE_ENV=production, or build it without stripDocuments ' +
          "(stripDocuments: 'production' strips production builds only).",
      );
      delete process.env.NODE_ENV;
      expect(() => toDocument({ ...artifact })).toThrow('and NODE_ENV is not set here.');
    } finally {
      process.env.NODE_ENV = previous;
    }
  });
});
