/**
 * `connect(signal)` without a view library: the live-query scenarios read by an effect
 * that records every value it sees (see `session.ts`), and the rest of the api on a
 * signal-made api (fetch, query, preload, watch, mutations, subscriptions).
 */
import { signal } from '@preact/signals-core';
import { Client, cacheExchange, subscriptionExchange, type Exchange, type ExecutionResult } from '@urql/core';
import { cacheExchange as graphcache } from '@urql/exchange-graphcache';
import { describe, expect, it } from 'vitest';
import type { OperationArtifact } from '../src/index.ts';
import { connect } from '../src/signals.ts';
import { until } from './scenarios.ts';
import { account, effectReader, rename, sessionScenarios, sleep, texts, todos } from './session.ts';

sessionScenarios(effectReader);

const tick: OperationArtifact = {
  kind: 'subscription',
  name: 'SessionTickSubscription',
  id: 'SessionTickSubscription',
  document: 'subscription SessionTickSubscription { todoChanged { __typename id text } }',
  typenames: ['Todo'],
};

const caches = [['document cache', (): true => true], ['Graphcache', (): Exchange => graphcache()]] as const;

describe.each(caches)('the rest of a connect(signal) api: %s', (_name, cache) => {
  function signedIn(first: 'a' | null = 'a') {
    const a = account('a', cache);
    const b = account('b', cache);
    const session = signal<Client | null>(first === 'a' ? a.client : null);
    return { a, b, session, api: connect(session) };
  }

  it('is one api per signal, whose client is the signal\'s value', () => {
    const { a, b, session, api } = signedIn();
    expect(connect(session)).toBe(api);
    expect(api.client).toBe(a.client);
    session.value = b.client;
    expect(api.client).toBe(b.client);
    session.value = null;
    expect(api.client).toBeNull();
  });

  it('with no client: preload resolves without sending; fetch, query, mutations and subscriptions reject, and nothing waits for the next client', async () => {
    const { a, session, api } = signedIn(null);
    await expect(api.preload(todos, 2)).resolves.toBeUndefined();
    await expect(api.fetch(todos, 2)).rejects.toThrow(/needs a client.*holds null/);
    await expect(api.query(todos.artifact, () => [{ limit: 2 }, undefined], (data: unknown) => data)).rejects.toThrow(/needs a client/);
    await expect(api.mutation(rename, 'renameTodo', { id: 't1', text: 'x' })).rejects.toThrow(/needs a client/);
    await expect(api.subscription(tick, 'todoChanged')[Symbol.asyncIterator]().next()).rejects.toThrow(/needs a client/);
    session.value = a.client;
    await sleep(20);
    // Nothing was kept for the next client.
    expect(a.server.requests).toHaveLength(0);
  });

  it('each call uses the client current when it is made', async () => {
    const { a, b, session, api } = signedIn();
    expect(texts(await api.fetch(todos, 2))).toBe('t1a t2a');
    session.value = b.client;
    expect(texts(await api.fetch(todos, 2))).toBe('t1b t2b');
    await expect(api.mutation(rename, 'renameTodo', { id: 't1', text: 'renamed' })).resolves.toMatchObject({ text: 'renamed' });
    expect(a.server.todos[0]!.text).toBe('t1a');
    expect(b.server.todos[0]!.text).toBe('renamed');
    await api.preload(todos, 3);
    expect(b.server.requests.at(-1)).toEqual({ operation: 'session_todosQuery', variables: { limit: 3 } });
  });

  it('fetch and query on their way at a switch reject as for an aborted signal, and their answer reaches nothing', async () => {
    const { a, b, session, api } = signedIn();
    a.server.delay = () => 40;
    const fetched = api.fetch(todos, 2);
    const queried = api.query(todos.artifact, () => [{ limit: 3 }, undefined], (data: unknown) => data);
    await until(() => expect(a.server.requests).toHaveLength(2));
    session.value = b.client;
    await expect(fetched).rejects.toMatchObject({ name: 'AbortError' });
    await expect(queried).rejects.toMatchObject({ name: 'AbortError' });
    expect(new Set(a.tornDown)).toEqual(new Set(a.started));
    await sleep(60);
    // Nothing of it is in the next client's cache: a live query there asks its own server.
    const list = api.live(todos, 2);
    expect(list.data.peek()).toBeUndefined();
    expect(b.server.requests).toHaveLength(0);
  });

  it('a caller\'s own signal still aborts', async () => {
    const { a, api } = signedIn();
    a.server.delay = () => 40;
    const controller = new AbortController();
    const fetched = api.fetch(todos, 2, { signal: controller.signal });
    controller.abort();
    await expect(fetched).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('watch follows the client: its listener hears the new one start, never the last one\'s data', async () => {
    const { b, session, api } = signedIn();
    const heard: string[] = [];
    const stop = api.watch(todos, 2, (state: { data?: unknown; loading: boolean }) => heard.push(`${texts(state.data) ?? '-'}${state.loading ? ' (loading)' : ''}`));
    await until(() => expect(heard.at(-1)).toBe('t1a t2a'));
    session.value = b.client;
    expect(heard.at(-1)).toBe('- (loading)');
    const switched = heard.length;
    await until(() => expect(heard.at(-1)).toBe('t1b t2b'));
    session.value = null;
    expect(heard.at(-1)).toBe('-');
    expect(heard.slice(switched).filter((value) => value.includes('a'))).toEqual([]);
    session.value = b.client;
    await until(() => expect(heard.at(-1)).toBe('t1b t2b'));
    stop.update(3);
    await until(() => expect(heard.at(-1)).toBe('t1b t2b t3b'));
    stop();
    session.value = null;
    expect(heard.at(-1)).toBe('t1b t2b t3b');
  });

  it('a subscription ends at a switch: the last session\'s events reach nothing', async () => {
    const sinks = new Map<string, { next(result: ExecutionResult): void; closed: boolean }>();
    const subscribing = (name: string) => new Client({
      url: `http://localhost/${name}`,
      exchanges: [cache() === true ? cacheExchange : graphcache(), subscriptionExchange({
        forwardSubscription: () => ({
          subscribe(sink) {
            const stream = { next: (result: ExecutionResult) => sink.next(result), closed: false };
            sinks.set(name, stream);
            return { unsubscribe: () => void (stream.closed = true) };
          },
        }),
      })],
    });
    const a = subscribing('a');
    const session = signal<Client | null>(a);
    const api = connect(session);
    const events = api.subscription(tick, 'todoChanged')[Symbol.asyncIterator]();
    const first = events.next();
    await until(() => expect(sinks.get('a')).toBeDefined());
    sinks.get('a')!.next({ data: { todoChanged: { __typename: 'Todo', id: 't1', text: 'one' } } });
    expect((await first).value).toMatchObject({ text: 'one' });
    const second = events.next();
    session.value = subscribing('b');
    await expect(second).rejects.toMatchObject({ name: 'AbortError' });
    expect(sinks.get('a')!.closed).toBe(true);
  });
});

