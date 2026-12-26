/**
 * Cancelling `api.fetch`, `api.query` and `api.preload` with an `AbortSignal`: the promise
 * rejects with the signal's reason at once, the request is let go (urql tears it down when
 * nothing else reads it, which aborts the fetch), an already-aborted signal sends nothing,
 * and an answer that arrives anyway reaches nothing of the call. urql's document cache and
 * Graphcache. The signals entry's `connect` hands out the same three functions.
 */
import { Client, cacheExchange, createRequest, fetchExchange, makeOperation, type Exchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { describe, expect, it } from 'vitest';
import { connect as connectCore, type CompiledDefinition } from '../src/client.ts';
import { toDocument } from '../src/index.ts';
import { until } from './scenarios.ts';

const definition: CompiledDefinition = {
  arity: 0,
  artifact: {
    kind: 'query',
    name: 'AbortQuery',
    id: 'abort',
    document: 'query AbortQuery { viewer { __typename id name } }',
    typenames: ['User'],
  },
  variables: () => [{}, undefined],
  read: (data) => (data as { viewer: { name: string } }).viewer.name,
};

const removeMutation = 'mutation AbortRemove { removeViewer { __typename id } }';

/** A server whose answers wait until the test lets them go; `honor: false` answers even after the transport aborted. */
function controlled(cache: () => Exchange, honor = true) {
  const sent: { signal: AbortSignal | undefined; finish(): void }[] = [];
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: [cache(), fetchExchange],
    preferGetMethod: false,
    fetch: (_url, init) =>
      new Promise<Response>((resolve, reject) => {
        const signal = init?.signal ?? undefined;
        const mutation = String(init?.body).includes('mutation');
        if (honor)
          signal?.addEventListener('abort', () => reject(new DOMException('request aborted', 'AbortError')), {
            once: true,
          });
        sent.push({
          signal,
          finish: () =>
            resolve(
              Response.json({
                data: mutation
                  ? { removeViewer: { __typename: 'User', id: 'u1' } }
                  : { viewer: { __typename: 'User', id: 'u1', name: 'Ada' } },
              }),
            ),
        });
      }),
  });
  return { client, sent };
}

const outcomeOf = (promise: Promise<unknown>) =>
  promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) }),
  );

/** Ends the running request of the definition, as an exchange may. */
function tearDown(client: Client) {
  const { key, query } = createRequest(toDocument(definition.artifact), {});
  client.reexecuteOperation(
    makeOperation(
      'teardown',
      { key, query, variables: {} },
      client.createRequestOperation('query', { key, query, variables: {} }).context,
    ),
  );
}

const run = {
  fetch: (api: ReturnType<typeof connectCore>, options: object) => api.fetch(definition, options),
  query: (api: ReturnType<typeof connectCore>, options: object) =>
    api.query(definition.artifact, definition.variables, definition.read, options),
  preload: (api: ReturnType<typeof connectCore>, options: object) => api.preload(definition, options),
};

describe.each([
  ['document cache', () => cacheExchange],
  ['Graphcache', () => graphcache()],
] as const)('%s', (_cache, cache) => {
  describe('connect', () => {
    it.each(['fetch', 'query', 'preload'] as const)(
      "api.%s rejects with the signal's reason at once and aborts the transport",
      async (method) => {
        const { client, sent } = controlled(cache);
        const api = connectCore(client);
        const controller = new AbortController();
        const outcome = outcomeOf(run[method](api, { signal: controller.signal }));
        await until(() => expect(sent).toHaveLength(1));
        controller.abort();
        expect(await outcome).toEqual({ error: 'AbortError: This operation was aborted' });
        await until(() => expect(sent[0]!.signal?.aborted).toBe(true));
      },
    );

    it.each(['fetch', 'query', 'preload'] as const)(
      'api.%s with a signal already aborted sends nothing',
      async (method) => {
        const { client, sent } = controlled(cache);
        const reason = new Error('navigated away');
        const outcome = await outcomeOf(run[method](connectCore(client), { signal: AbortSignal.abort(reason) }));
        expect(outcome).toEqual({ error: 'Error: navigated away' });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(sent).toHaveLength(0);
      },
    );
  });

  it.each([
    ['fetch', 'plain'],
    ['fetch', 'with a signal'],
    ['query', 'plain'],
    ['query', 'with a signal'],
  ] as const)('api.%s, %s, rejects when something else ends its request', async (method, form) => {
    const { client, sent } = controlled(cache);
    const signal = new AbortController().signal;
    const outcome = outcomeOf(run[method](connectCore(client), form === 'plain' ? {} : { signal }));
    await until(() => expect(sent).toHaveLength(1));
    tearDown(client);
    expect(await outcome).toEqual({ error: expect.stringMatching(/^Error: tactiql: the request was ended before/) });
  });

  it.each(['plain', 'with a signal'] as const)(
    'api.preload, %s, settles when something else ends its request, and the next one asks again',
    async (form) => {
      const { client, sent } = controlled(cache);
      const api = connectCore(client);
      const signal = new AbortController().signal;
      const outcome = outcomeOf(run.preload(api, form === 'plain' ? {} : { signal }));
      await until(() => expect(sent).toHaveLength(1));
      tearDown(client);
      expect(await outcome).toEqual({ value: undefined });
      const again = api.preload(definition);
      await until(() => expect(sent).toHaveLength(2));
      sent[1]!.finish();
      await again;
    },
  );

  it.each(['fetch', 'query'] as const)("api.%s takes urql's context.fetchOptions.signal too", async (method) => {
    const { client, sent } = controlled(cache);
    const controller = new AbortController();
    const outcome = outcomeOf(
      run[method](connectCore(client), { context: { fetchOptions: { signal: controller.signal } } }),
    );
    await until(() => expect(sent).toHaveLength(1));
    controller.abort();
    expect(await outcome).toEqual({ error: 'AbortError: This operation was aborted' });
    await until(() => expect(sent[0]!.signal?.aborted).toBe(true));
  });

  it('an answer that arrives after the abort reaches nothing of the call: a later preload asks again', async () => {
    const { client, sent } = controlled(cache, false);
    const api = connectCore(client);
    const controller = new AbortController();
    const aborted = outcomeOf(api.preload(definition, { signal: controller.signal }));
    await until(() => expect(sent).toHaveLength(1));
    controller.abort();
    expect(await aborted).toEqual({ error: 'AbortError: This operation was aborted' });
    // The server answers anyway: the call is over, its promise stays rejected.
    sent[0]!.finish();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const again = api.preload(definition);
    await until(() => expect(sent).toHaveLength(2));
    sent[1]!.finish();
    await again;
  });

  it('aborting one reader of a request leaves it running for the others', async () => {
    const { client, sent } = controlled(cache);
    const api = connectCore(client);
    const states: unknown[] = [];
    const stop = api.watch(definition, (state: { data: unknown }) => states.push(state.data));
    try {
      await until(() => expect(sent).toHaveLength(1));
      const controller = new AbortController();
      const outcome = outcomeOf(api.fetch(definition, { signal: controller.signal, requestPolicy: 'cache-first' }));
      controller.abort();
      expect(await outcome).toEqual({ error: 'AbortError: This operation was aborted' });
      expect(sent[0]!.signal?.aborted).toBe(false);
      sent[0]!.finish();
      await until(() => expect(states).toContain('Ada'));
    } finally {
      stop();
    }
  });

  it('stopping the last watcher aborts the transport', async () => {
    const { client, sent } = controlled(cache);
    const stop = connectCore(client).watch(definition, () => {});
    await until(() => expect(sent).toHaveLength(1));
    stop();
    await until(() => expect(sent[0]!.signal?.aborted).toBe(true));
  });

  // Why mutations take no signal: urql sends no teardown for a mutation, so letting go of
  // one never aborts its request. If this fails, urql started to, and `mutate` can take one.
  it('urql does not abort a mutation it was let go of', async () => {
    const { client, sent } = controlled(cache);
    const subscription = client.mutation(removeMutation, {}).subscribe(() => {});
    await until(() => expect(sent).toHaveLength(1));
    subscription.unsubscribe();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent[0]!.signal?.aborted).toBe(false);
    sent[0]!.finish();
  });
});
