/**
 * `connect(signal)` without a view library: the live-query scenarios read by an effect
 * that records every value it sees (see `session.ts`), and the rest of the api on a
 * signal-made api (fetch, query, preload, watch, mutations, subscriptions).
 */
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { effect, signal } from '@preact/signals-core';
import { Client, cacheExchange, type Exchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { describe, expect, it } from 'vitest';
import { replacedInSession } from '../src/client.ts';
import { connect, refetch } from '../src/signals.ts';
import { lineOf, requestLog } from '../src/testing.ts';
import { until } from './scenarios.ts';
import { account, effectReader, rename, sessionScenarios, sleep, subscribing, texts, tick, todos } from './session.ts';

sessionScenarios(effectReader);

it('releases abandoned sessions and signed-out clients while still recognizing a replacement at hydration', async () => {
  const client = () => new Client({ url: 'http://localhost/graphql', exchanges: [cacheExchange] });
  const session = signal<Client | null>(null);
  const api = connect(session);
  function signOut() {
    session.value = client();
    const ref = new WeakRef(session.value);
    expect(replacedInSession(session.value)).toBe(false);
    session.value = null;
    return ref;
  }
  function request() {
    const temporary = signal<Client | null>(client());
    connect(temporary);
    return new WeakRef(temporary);
  }
  const old = signOut();
  const abandoned = request();
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  // WeakRef keeps its target alive until the end of the current job, and a collection that was under way keeps
  // what it already marked: a later one frees it. What is held stays through every one of them.
  for (let round = 0; round < 5 && (abandoned.deref() || old.deref()); round++) {
    await new Promise<void>((done) => setImmediate(done));
    gc();
  }
  expect({ session: !!abandoned.deref(), client: !!old.deref() }).toEqual({ session: false, client: false });
  session.value = client();
  expect(replacedInSession(api.client!)).toBe(true);
  expect(replacedInSession(api.client!)).toBe(false);
});

const caches = [
  ['document cache', (): true => true],
  ['Graphcache', (): Exchange => graphcache()],
] as const;

describe.each(caches)('the rest of a connect(signal) api: %s', (_name, cache) => {
  function signedIn(first: 'a' | null = 'a') {
    const a = account('a', cache);
    const b = account('b', cache);
    const session = signal<Client | null>(first === 'a' ? a.client : null);
    return { a, b, session, api: connect(session) };
  }

  it("is one api per signal, whose client is the signal's value", () => {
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
    await expect(
      api.query(
        todos.artifact,
        () => [{ limit: 2 }, undefined],
        (data: unknown) => data,
      ),
    ).rejects.toThrow(/needs a client/);
    await expect(api.mutation(rename, 'renameTodo', { id: 't1', text: 'x' })).rejects.toThrow(/needs a client/);
    await expect(api.subscription(tick, 'todoChanged')[Symbol.asyncIterator]().next()).rejects.toThrow(
      /needs a client/,
    );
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
    await expect(api.mutation(rename, 'renameTodo', { id: 't1', text: 'renamed' })).resolves.toMatchObject({
      text: 'renamed',
    });
    expect(a.server.todos[0]!.text).toBe('t1a');
    expect(b.server.todos[0]!.text).toBe('renamed');
    await api.preload(todos, 3);
    expect(b.server.requests.at(-1)).toEqual({ operation: 'session_todosQuery', variables: { limit: 3 } });
  });

  it('fetch and query on their way at a switch reject as for an aborted signal, and their answer reaches nothing', async () => {
    const { a, b, session, api } = signedIn();
    a.server.delay = () => 40;
    const fetched = api.fetch(todos, 2);
    const queried = api.query(
      todos.artifact,
      () => [{ limit: 3 }, undefined],
      (data: unknown) => data,
    );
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

  it("a caller's own signal still aborts", async () => {
    const { a, api } = signedIn();
    a.server.delay = () => 40;
    const controller = new AbortController();
    const fetched = api.fetch(todos, 2, { signal: controller.signal });
    controller.abort();
    await expect(fetched).rejects.toMatchObject({ name: 'AbortError' });
  });

  it("watch follows the client: its listener hears the new one start, never the last one's data", async () => {
    const { b, session, api } = signedIn();
    const heard: string[] = [];
    const stop = api.watch(todos, 2, (state: { data?: unknown; loading: boolean }) =>
      heard.push(`${texts(state.data) ?? '-'}${state.loading ? ' (loading)' : ''}`),
    );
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

  it("a subscription ends at a switch: the last session's events reach nothing", async () => {
    const a = subscribing('a', cache);
    const session = signal<Client | null>(a.client);
    const api = connect(session);
    const events = api.subscription(tick, 'todoChanged')[Symbol.asyncIterator]();
    const first = events.next();
    await until(() => expect(a.open()).toBe(true));
    a.push('one');
    expect((await first).value).toMatchObject({ text: 'one' });
    const second = events.next();
    session.value = subscribing('b', cache).client;
    await expect(second).rejects.toMatchObject({ name: 'AbortError' });
    expect(a.closed()).toBe(true);
  });

  it('an idle subscription is let go of at the switch: its stream closes at once, what it buffered is dropped, and the next read rejects', async () => {
    const a = subscribing('a', cache);
    const session = signal<Client | null>(a.client);
    const api = connect(session);
    const events = api.subscription(tick, 'todoChanged')[Symbol.asyncIterator]();
    try {
      await until(() => expect(a.open()).toBe(true));
      // An event arrives while nobody reads: the stream buffers it.
      a.push('previous account');
      session.value = null;
      const closedAtSwitch = a.closed();
      const [next] = await Promise.allSettled([events.next()]);
      expect({ closedAtSwitch, next }).toMatchObject({
        closedAtSwitch: true,
        next: { status: 'rejected', reason: { name: 'AbortError' } },
      });
      await expect(events.next()).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      await events.return?.();
    }
  });

  it('watch: stop() called by the listener when it hears the switch stops it: the next client is asked nothing and the listener is not called again', async () => {
    const { b, session, api } = signedIn();
    const heard: string[] = [];
    let stopped = false;
    const stop: { (): void } = api.watch(todos, 2, (state: { data?: unknown; loading: boolean }) => {
      heard.push(texts(state.data) ?? (state.loading ? 'loading' : 'none'));
      // The account this listener was for is gone: it stops its watch.
      if (heard.includes('t1a t2a') && state.data === undefined) {
        stopped = true;
        stop();
      }
    });
    await until(() => expect(heard.at(-1)).toBe('t1a t2a'));
    session.value = b.client;
    expect(stopped).toBe(true);
    const after = heard.length;
    await sleep(30);
    expect({
      heardAfterStop: heard.slice(after),
      sentToB: b.server.requests.length,
      runningOnB: new Set(b.started).size - new Set(b.tornDown).size,
    }).toEqual({ heardAfterStop: [], sentToB: 0, runningOnB: 0 });
    session.value = null;
    expect(heard.slice(after)).toEqual([]);
  });

  it('watch: update() called by the listener when it hears the switch watches the new argument on the next client', async () => {
    const { b, session, api } = signedIn();
    const heard: string[] = [];
    const watching: { (): void; update(arg: unknown): void } = api.watch(
      todos,
      2,
      (state: { data?: unknown; loading: boolean }) => {
        heard.push(texts(state.data) ?? (state.loading ? 'loading' : 'none'));
        if (heard.includes('t1a t2a') && state.data === undefined && heard.at(-2) === 't1a t2a') watching.update(3);
      },
    );
    await until(() => expect(heard.at(-1)).toBe('t1a t2a'));
    session.value = b.client;
    await until(() => expect(heard.at(-1)).toBe('t1b t2b t3b'));
    expect(b.server.requests.map((request) => request.variables)).toEqual([{ limit: 3 }]);
    expect(new Set(b.started).size - new Set(b.tornDown).size).toBe(1);
    watching();
  });

  it('watch: an answer on its way at the switch is never heard', async () => {
    const { a, b, session, api } = signedIn();
    let answer: (() => void) | undefined;
    a.server.hold = () => new Promise<void>((resolve) => (answer = resolve));
    const heard: string[] = [];
    const stop = api.watch(todos, 2, (state: { data?: unknown; loading: boolean }) =>
      heard.push(`${texts(state.data) ?? '-'}${state.loading ? ' (loading)' : ''}`),
    );
    await until(() => expect(answer).toBeDefined());
    session.value = b.client;
    answer!();
    await until(() => expect(heard.at(-1)).toBe('t1b t2b'));
    await sleep(10);
    expect(heard.filter((value) => /\bt\da\b/.test(value))).toEqual([]);
    stop();
  });
});

describe.each(caches)('why a live query sent each request: %s', (_name, cache) => {
  it('the request log tells why each request of a live query was sent: mount, an argument change, a refetch, a mutation, a client change', async () => {
    const a = account('a', cache);
    const b = account('b', cache);
    const session = signal<Client | null>(a.client);
    const api = connect(session);
    const logA = requestLog(a.client);
    const logB = requestLog(b.client);
    // The same, printed: each line once its reason can no longer change (the mutation's refetch is attributed after it was seen).
    const printedA: string[] = [];
    const printA = requestLog(a.client, (line) => printedA.push(line));
    const limit = signal(2);
    const list = api.live(todos, limit);
    const heard: string[] = [];
    const stop = effect(() => void heard.push(texts(list.data.value) ?? '-'));
    await until(() => expect(heard.at(-1)).toBe('t1a t2a'));
    limit.value = 3;
    await until(() => expect(heard.at(-1)).toBe('t1a t2a t3a'));
    await refetch(list);
    await api.mutation(rename, 'renameTodo', { id: 't1', text: 'renamed' }, { refetch: ['Todo'] });
    await until(() => expect(heard.at(-1)).toBe('renamed t2a t3a'));
    await sleep(20);
    session.value = b.client;
    await until(() => expect(heard.at(-1)).toBe('t1b t2b t3b'));
    await sleep(20);
    stop();
    const sent = (log: ReturnType<typeof requestLog>) => log.filter((entry) => entry.outcome === 'network').map(lineOf);
    expect(sent(logA)).toEqual([
      'query session_todosQuery (mount)',
      'query session_todosQuery (arguments)',
      'query session_todosQuery (refetch)',
      'mutation renameTodo (call)',
      'query session_todosQuery (mutation: renameTodo) after 5',
    ]);
    expect(logA.find((entry) => entry.reason === 'arguments')?.cause).toEqual({
      name: 'session_todosQuery',
      variables: ['limit'],
    });
    // The new account's first request says why: the client changed.
    expect(sent(logB)).toEqual(['query session_todosQuery (client)']);
    // Printed and kept agree, line for line.
    // The first read of the cache is the mount's, marked as a component's is.
    expect(logA.lines[0]).toBe('query session_todosQuery (mount) [cache]');
    expect(printedA).toEqual(logA.map(lineOf));
    expect(printedA).toContain('query session_todosQuery (mutation: renameTodo) after 5');
    // Every entry has its outcome, and one network entry per request the server got: Graphcache
    // asks the key again while the mutation's refetch is on its way and hands that request's
    // answer to its own ask, which the log shows as the cache's.
    expect(logA.filter((entry) => entry.outcome === undefined)).toEqual([]);
    expect(sent(logA)).toHaveLength(a.server.requests.length);
    logA.stop();
    logB.stop();
    printA.stop();
  });

  it('the request log tells why api.watch asked the next client', async () => {
    const a = account('a', cache);
    const b = account('b', cache);
    const session = signal<Client | null>(null);
    const api = connect(session);
    const logA = requestLog(a.client);
    const logB = requestLog(b.client);
    const heard: string[] = [];
    const stop = api.watch(todos, 2, (state: { data?: unknown }) => heard.push(texts(state.data) ?? '-'));
    session.value = a.client;
    await until(() => expect(heard.at(-1)).toBe('t1a t2a'));
    session.value = b.client;
    await until(() => expect(heard.at(-1)).toBe('t1b t2b'));
    stop();
    expect(logA.filter((entry) => entry.outcome === 'network').map(lineOf)).toEqual([
      'query session_todosQuery (client)',
    ]);
    expect(logB.filter((entry) => entry.outcome === 'network').map(lineOf)).toEqual([
      'query session_todosQuery (client)',
    ]);
    logA.stop();
    logB.stop();
  });
});
