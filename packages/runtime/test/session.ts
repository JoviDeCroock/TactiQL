/**
 * `connect(signal)`: an api whose live queries follow a signal of clients (sign-in,
 * sign-out, another account). The same scenarios run with three readers: an effect that
 * records every value it sees (`live-session.test.ts`), a React component and a Preact
 * component (`react-session.test.ts`, `preact-session.test.ts`), each on urql's document
 * cache and on Graphcache. Two servers stand for two accounts: the first one's texts end in
 * `a`, the second one's in `b`, so a reader that ever shows the old account's data after a
 * switch shows an `a`.
 */
import { batch, computed, effect, signal } from '@preact/signals-core';
import {
  Client,
  cacheExchange,
  fetchExchange,
  makeResult,
  ssrExchange,
  subscriptionExchange,
  type Exchange,
  type ExecutionResult,
  type Operation,
} from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { describe, expect, it } from 'vitest';
import { merge, makeSubject, onPush, pipe } from 'wonka';
import type { CompiledDefinition } from '../src/client.ts';
import type { OperationArtifact } from '../src/index.ts';
import { connect, isStale, refetch, type Live } from '../src/signals.ts';
import { mockLive, requestLog, restoreLive } from '../src/testing.ts';
import { createServer, until } from './scenarios.ts';

/** What renders a live query: an effect, a React component or a Preact component. */
export interface SessionReader {
  name: string;
  /** Mounts a reader whose output is `render()`, recording each value it shows. */
  mount(render: () => string): Promise<Mounted>;
  /**
   * Mounts a reader that runs `setup` in its effect (once; React's StrictMode runs it, its
   * cleanup and it again) and shows what `setup` hands `show`; unmounting runs the cleanup.
   */
  mountEffect(setup: (show: (text: string) => void) => () => void): Promise<Mounted>;
  /** Runs a change the way the reader's framework expects one (React's `act`). */
  change(update: () => void): Promise<void>;
}

export interface Mounted {
  /** Every value the reader showed, in order. */
  readonly seen: string[];
  text(): string;
  unmount(): Promise<void>;
}

interface Todo {
  id: string;
  text: string | null;
}

const todosArtifact: OperationArtifact = {
  kind: 'query',
  name: 'session_todosQuery',
  id: 'session_todosQuery',
  document: 'query session_todosQuery($limit: Int) { todos_1: todos(limit: $limit) { __typename id text } }',
  typenames: ['Todo'],
};

/** `defineQuery((query, limit: number) => query.todos({ limit }))`. */
const todos: CompiledDefinition = {
  artifact: todosArtifact,
  arity: 1,
  variables: (limit) => [{ limit }, limit],
  read: (data) => (data as { todos_1: Todo[] }).todos_1,
};

/** A second definition over the same field, for a computed over two live queries. */
const firstTodo: CompiledDefinition = {
  artifact: {
    ...todosArtifact,
    name: 'session_firstQuery',
    id: 'session_firstQuery',
    document: 'query session_firstQuery { todos_1: todos(limit: 1) { __typename id text } }',
  },
  arity: 0,
  variables: () => [{}, undefined],
  read: (data) => (data as { todos_1: Todo[] }).todos_1[0],
};

const rename: OperationArtifact = {
  kind: 'mutation',
  name: 'SessionRenameMutation',
  id: 'SessionRenameMutation',
  document:
    'mutation SessionRenameMutation($id: ID!, $text: String!) { renameTodo(id: $id, text: $text) { __typename id text } }',
  typenames: ['Todo'],
  optimistic: { keys: { Todo: ['id'] } },
};

const texts = (list: unknown) => (list as Todo[] | undefined)?.map((todo) => todo.text).join(' ');
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** What a reader shows of a live query: its data, else whether it loads, else its error. */
const view = (live: Live<unknown>) => () => {
  const data = live.data.value;
  if (data !== undefined) return texts(data) ?? 'nothing';
  if (live.loading.value) return 'Loading';
  return live.error.value ? `error: ${live.error.value.message}` : 'Signed out';
};

/** Whether a value shown after a switch came from the first account (`a`): it never may. */
const fromA = (value: string) => /\bt\d+a\b/.test(value);

/** An account: a server whose texts end in its letter, and a client for it, with its operations and teardowns counted. */
function account(letter: string, cache: () => true | Exchange) {
  const server = createServer();
  server.revise(letter);
  const started: number[] = [];
  const tornDown: number[] = [];
  const operations: Operation[] = [];
  /** Answers pushed into the client's exchanges as if the network sent them now (a late answer, a subscription event). */
  const late = makeSubject<ReturnType<typeof makeResult>>();
  const pushing: Exchange =
    ({ forward }) =>
    (operations$) =>
      merge([forward(operations$), late.source]);
  const counting: Exchange =
    ({ forward }) =>
    (operations$) =>
      forward(
        pipe(
          operations$,
          onPush((operation) => {
            if (operation.kind === 'teardown') tornDown.push(operation.key);
            else if (operation.kind === 'query') {
              started.push(operation.key);
              operations.push(operation);
            }
          }),
        ),
      );
  const made = cache();
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: [counting, made === true ? cacheExchange : made, pushing, fetchExchange],
    fetch: server.fetch,
    preferGetMethod: false,
  });
  return {
    server,
    client,
    started,
    tornDown,
    /** Pushes an answer for the last query operation this client started, through its cache. */
    pushLate(data: Record<string, unknown>) {
      late.next(makeResult(operations.at(-1)!, { data }));
    },
  };
}

const tick: OperationArtifact = {
  kind: 'subscription',
  name: 'SessionTickSubscription',
  id: 'SessionTickSubscription',
  document: 'subscription SessionTickSubscription { todoChanged { __typename id text } }',
  typenames: ['Todo'],
};

/** A client of one account whose subscriptions the test feeds: `push` sends an event on the stream opened last. */
function subscribing(name: string, cache: () => true | Exchange) {
  let stream: { next(result: ExecutionResult): void; closed: boolean } | undefined;
  const made = cache();
  const client = new Client({
    url: `http://localhost/${name}`,
    exchanges: [
      made === true ? cacheExchange : made,
      subscriptionExchange({
        forwardSubscription: () => ({
          subscribe(sink) {
            const opened = { next: (result: ExecutionResult) => sink.next(result), closed: false };
            stream = opened;
            return { unsubscribe: () => void (opened.closed = true) };
          },
        }),
      }),
    ],
  });
  return {
    client,
    /** Whether a stream is open now. */
    open: () => stream !== undefined && !stream.closed,
    /** Whether a stream was opened and is closed now. */
    closed: () => stream !== undefined && stream.closed,
    push: (text: string) => stream!.next({ data: { todoChanged: { __typename: 'Todo', id: 't1', text } } }),
  };
}

export function sessionScenarios(reader: SessionReader): void {
  const caches = [
    ['document cache', (): true => true],
    ['Graphcache', (): Exchange => graphcache()],
  ] as const;

  describe.each(caches)(`connect(signal), read by ${reader.name}: %s`, (_name, cache) => {
    /** The clients of two accounts, the first one signed in, and the api that follows the signal. */
    function signedIn(first: 'a' | null = 'a') {
      const a = account('a', cache);
      const b = account('b', cache);
      const session = signal<Client | null>(first === 'a' ? a.client : null);
      const api = connect(session);
      return { a, b, session, api };
    }

    it('shows nothing of the first account once the second signs in, in the same batch, with data on screen', async () => {
      const { a, b, session, api } = signedIn();
      const list = api.live(todos, 2);
      const mounted = await reader.mount(view(list));
      await until(() => expect(mounted.text()).toBe('t1a t2a'));
      let inBatch: unknown[] = [];
      await reader.change(() =>
        batch(() => {
          session.value = b.client;
          inBatch = [list.data.value, list.loading.value, list.error.value, isStale(list), list.data.peek()];
        }),
      );
      expect(inBatch).toEqual([undefined, true, undefined, false, undefined]);
      const switched = mounted.seen.length;
      await until(() => expect(mounted.text()).toBe('t1b t2b'));
      expect(mounted.seen.slice(switched).filter(fromA)).toEqual([]);
      expect(b.server.requests).toHaveLength(1);
      expect(a.server.requests).toHaveLength(1);
      await mounted.unmount();
    });

    it('keepPrevious keeps nothing of the first account', async () => {
      const { b, session, api } = signedIn();
      const limit = signal(2);
      const list = api.live(todos, limit, { keepPrevious: true });
      const mounted = await reader.mount(view(list));
      await until(() => expect(mounted.text()).toBe('t1a t2a'));
      b.server.delay = () => 30;
      let inBatch: unknown[] = [];
      await reader.change(() =>
        batch(() => {
          session.value = b.client;
          limit.value = 3;
          inBatch = [list.data.value, list.loading.value, isStale(list)];
        }),
      );
      expect(inBatch).toEqual([undefined, true, false]);
      const switched = mounted.seen.length;
      await until(() => expect(mounted.text()).toBe('t1b t2b t3b'));
      expect(mounted.seen.slice(switched).filter(fromA)).toEqual([]);
      // Within one account, keepPrevious keeps what is on screen as before.
      await reader.change(() => void (limit.value = 2));
      expect(list.data.peek()).toBeDefined();
      await until(() => expect(mounted.text()).toBe('t1b t2b'));
      await mounted.unmount();
    });

    it('a first load of the first account answers into nothing', async () => {
      const { a, b, session, api } = signedIn();
      a.server.delay = () => 40;
      const list = api.live(todos, 2);
      const mounted = await reader.mount(view(list));
      await until(() => expect(a.server.requests).toHaveLength(1));
      await reader.change(() => void (session.value = b.client));
      await until(() => expect(mounted.text()).toBe('t1b t2b'));
      await sleep(60);
      expect(mounted.text()).toBe('t1b t2b');
      expect(mounted.seen.filter(fromA)).toEqual([]);
      // Every query the first client started was torn down: nothing of it is kept running.
      expect(new Set(a.tornDown)).toEqual(new Set(a.started));
      await mounted.unmount();
    });

    it('a refetch on its way to the first account is let go of at the switch, and rejects', async () => {
      const { a, b, session, api } = signedIn();
      const list = api.live(todos, 2);
      const mounted = await reader.mount(view(list));
      await until(() => expect(mounted.text()).toBe('t1a t2a'));
      a.server.delay = () => 40;
      a.server.revise('A');
      const refetched = refetch(list).then(
        () => 'resolved',
        (error: unknown) => error,
      );
      await until(() => expect(a.server.requests).toHaveLength(2));
      await reader.change(() => void (session.value = b.client));
      await expect(refetched).resolves.toMatchObject({ name: 'AbortError' });
      await until(() => expect(mounted.text()).toBe('t1b t2b'));
      await sleep(60);
      expect(mounted.text()).toBe('t1b t2b');
      expect(mounted.seen.filter((value) => /t\dA/.test(value))).toEqual([]);
      expect(new Set(a.tornDown)).toEqual(new Set(a.started));
      await mounted.unmount();
    });

    it('a pending optimistic value of the first account does not show on the second, and its mutation settles on the first', async () => {
      const { a, b, session, api } = signedIn();
      const list = api.live(todos, 2);
      const mounted = await reader.mount(view(list));
      await until(() => expect(mounted.text()).toBe('t1a t2a'));
      a.server.delay = (_number, variables) => ('text' in variables ? 40 : 5);
      let done!: Promise<unknown>;
      await reader.change(
        () =>
          void (done = api.mutation(
            rename,
            'renameTodo',
            { id: 't1', text: 'renamed' },
            { optimistic: { id: 't1', text: 'optimistic' } },
          )),
      );
      await until(() => expect(mounted.text()).toBe('optimistic t2a'));
      await reader.change(() => void (session.value = b.client));
      const switched = mounted.seen.length;
      await until(() => expect(mounted.text()).toBe('t1b t2b'));
      // The mutation settles on its own client: code after `await` may run in the next session.
      await expect(done).resolves.toMatchObject({ id: 't1', text: 'renamed' });
      await until(() => expect(mounted.text()).toBe('t1b t2b'));
      await sleep(30);
      expect(mounted.text()).toBe('t1b t2b');
      expect(mounted.seen.slice(switched).filter((value) => fromA(value) || /optimistic|renamed/.test(value))).toEqual(
        [],
      );
      expect(b.server.requests.map((request) => request.operation)).toEqual(['session_todosQuery']);
      await mounted.unmount();
    });

    it('a late answer or subscription event for the first account reaches nothing', async () => {
      const { a, b, session, api } = signedIn();
      const list = api.live(todos, 2);
      const mounted = await reader.mount(view(list));
      await until(() => expect(mounted.text()).toBe('t1a t2a'));
      await reader.change(() => void (session.value = b.client));
      await until(() => expect(mounted.text()).toBe('t1b t2b'));
      await reader.change(() =>
        a.pushLate({
          todos_1: [
            { __typename: 'Todo', id: 't1', text: 'late' },
            { __typename: 'Todo', id: 't2', text: 'late' },
          ],
        }),
      );
      await sleep(20);
      expect(mounted.text()).toBe('t1b t2b');
      expect(mounted.seen.filter((value) => value.includes('late'))).toEqual([]);
      await mounted.unmount();
    });

    it('null, then a client, then null: nothing is sent while signed out', async () => {
      const { a, session, api } = signedIn(null);
      const list = api.live(todos, 2);
      expect([list.data.peek(), list.loading.peek(), list.error.peek()]).toEqual([undefined, false, undefined]);
      const mounted = await reader.mount(view(list));
      expect(mounted.text()).toBe('Signed out');
      await sleep(10);
      expect(a.server.requests).toHaveLength(0);
      let inBatch: unknown[] = [];
      await reader.change(() =>
        batch(() => {
          session.value = a.client;
          inBatch = [list.data.value, list.loading.value];
        }),
      );
      expect(inBatch).toEqual([undefined, true]);
      await until(() => expect(mounted.text()).toBe('t1a t2a'));
      await reader.change(() =>
        batch(() => {
          session.value = null;
          inBatch = [list.data.value, list.loading.value, list.error.value];
        }),
      );
      expect(inBatch).toEqual([undefined, false, undefined]);
      await until(() => expect(mounted.text()).toBe('Signed out'));
      expect(a.server.requests).toHaveLength(1);
      expect(new Set(a.tornDown)).toEqual(new Set(a.started));
      // A refetch while signed out has nothing to ask.
      await expect(refetch(list)).resolves.toBeUndefined();
      await mounted.unmount();
    });

    it("the first account, the second, the first again: the first one's cache is used again", async () => {
      const { a, b, session, api } = signedIn();
      const list = api.live(todos, 2);
      const mounted = await reader.mount(view(list));
      await until(() => expect(mounted.text()).toBe('t1a t2a'));
      await reader.change(() => void (session.value = b.client));
      await until(() => expect(mounted.text()).toBe('t1b t2b'));
      await reader.change(() => void (session.value = a.client));
      await until(() => expect(mounted.text()).toBe('t1a t2a'));
      const back = mounted.seen.lastIndexOf('t1b t2b');
      expect(mounted.seen.slice(back + 1).filter((value) => value.includes('b'))).toEqual([]);
      expect(a.server.requests).toHaveLength(1);
      expect(b.server.requests).toHaveLength(1);
      await mounted.unmount();
    });

    it('a computed over two live queries read inside the switch batch sees nothing of the first account', async () => {
      const { b, session, api } = signedIn();
      const list = api.live(todos, 2);
      const first = api.live(firstTodo);
      const both = computed(
        () => `${texts(list.data.value) ?? '-'} | ${(first.data.value as Todo | undefined)?.text ?? '-'}`,
      );
      const mounted = await reader.mount(() => both.value);
      await until(() => expect(mounted.text()).toBe('t1a t2a | t1a'));
      // A computed nobody watches, too.
      const unwatched = computed(
        () => `${texts(list.data.value) ?? '-'} | ${(first.data.value as Todo | undefined)?.text ?? '-'}`,
      );
      expect(unwatched.value).toBe('t1a t2a | t1a');
      let inBatch: string[] = [];
      await reader.change(() =>
        batch(() => {
          session.value = b.client;
          inBatch = [both.value, unwatched.value];
        }),
      );
      expect(inBatch).toEqual(['- | -', '- | -']);
      const switched = mounted.seen.length;
      await until(() => expect(mounted.text()).toBe('t1b t2b | t1b'));
      expect(mounted.seen.slice(switched).filter(fromA)).toEqual([]);
      expect(unwatched.value).toBe('t1b t2b | t1b');
      await mounted.unmount();
    });

    it("a live query nothing observes stays lazy, and never hands out the first account's data", async () => {
      const { a, b, session, api } = signedIn();
      await api.fetch(todos, 2);
      const list = api.live(todos, 2);
      expect(texts(list.data.peek())).toBe('t1a t2a');
      const count = computed(() => texts(list.data.value) ?? (list.loading.value ? 'Loading' : 'Signed out'));
      expect(count.value).toBe('t1a t2a');
      session.value = b.client;
      expect([list.data.peek(), list.loading.peek()]).toEqual([undefined, true]);
      expect(count.value).toBe('Loading');
      await sleep(10);
      // Reading starts nothing.
      expect(b.server.requests).toHaveLength(0);
      // The second account's own cache is read, as for any live query.
      await api.fetch(todos, 2);
      expect(count.value).toBe('t1b t2b');
      session.value = null;
      expect(count.value).toBe('Signed out');
      expect(a.server.requests).toHaveLength(1);
    });

    it('uses a preload made on sign-in', async () => {
      const { b, session, api } = signedIn(null);
      const list = api.live(todos, 2);
      const mounted = await reader.mount(view(list));
      await reader.change(() => {
        session.value = b.client;
        void api.preload(todos, 2);
      });
      await until(() => expect(mounted.text()).toBe('t1b t2b'));
      expect(b.server.requests).toHaveLength(1);
      await mounted.unmount();
    });

    it('a subscription iterated with for await in an effect ends at the switch: its stream closes at once, and an event on its way is never shown', async () => {
      const a = subscribing('a', cache);
      const b = subscribing('b', cache);
      const session = signal<Client | null>(a.client);
      const api = connect(session);
      const mounted = await reader.mountEffect((show) => {
        const iterator = api.subscription(tick, 'todoChanged')[Symbol.asyncIterator]();
        void (async () => {
          try {
            for await (const event of { [Symbol.asyncIterator]: () => iterator }) show((event as Todo).text!);
          } catch (error) {
            show(`ended: ${(error as Error).name}`);
          }
        })();
        return () => void iterator.return?.();
      });
      await until(() => expect(a.open()).toBe(true));
      await reader.change(() => a.push('one'));
      await until(() => expect(mounted.text()).toBe('one'));
      let closedAtSwitch = false;
      // An event of the first account arrives, and the second signs in before the loop reads it.
      await reader.change(() => {
        a.push('two');
        session.value = b.client;
        closedAtSwitch = a.closed();
      });
      expect(closedAtSwitch).toBe(true);
      await until(() => expect(mounted.text()).toBe('ended: AbortError'));
      expect(mounted.seen.filter((text) => text === 'two')).toEqual([]);
      await mounted.unmount();
    });

    it('mockLive and restoreLive still work', async () => {
      const { b, session, api } = signedIn();
      const list = api.live(todos, 2);
      const mounted = await reader.mount(view(list));
      await until(() => expect(mounted.text()).toBe('t1a t2a'));
      await reader.change(() => void mockLive(list, [{ id: 'm', text: 'mocked' }]));
      await until(() => expect(mounted.text()).toBe('mocked'));
      await reader.change(() => void (session.value = b.client));
      expect(mounted.text()).toBe('mocked');
      await reader.change(() => restoreLive());
      await until(() => expect(mounted.text()).toBe('t1b t2b'));
      expect(mounted.seen.slice(mounted.seen.lastIndexOf('mocked') + 1).filter(fromA)).toEqual([]);
      await mounted.unmount();
    });
  });
}

/** The reader of `live-session.test.ts`: an effect that records every value it sees. */
export const effectReader: SessionReader = {
  name: 'an effect',
  async mount(render) {
    const seen: string[] = [];
    const stop = effect(() => void seen.push(render()));
    return { seen, text: () => seen.at(-1)!, unmount: async () => stop() };
  },
  async mountEffect(setup) {
    const seen: string[] = [];
    const cleanup = setup((text) => void seen.push(text));
    return { seen, text: () => seen.at(-1) ?? '', unmount: async () => cleanup() };
  },
  async change(update) {
    update();
  },
};

export { account, rename, subscribing, tick, todos, texts, sleep };

/** A browser client restoring what a server's client fetched (urql's `ssrExchange`), and its request log. */
export async function restored(fetched: (client: Client) => Promise<unknown>, staleWhileRevalidate = false) {
  const server = createServer();
  const make = (ssr: ReturnType<typeof ssrExchange>) =>
    new Client({
      url: 'http://localhost/graphql',
      exchanges: [cacheExchange, ssr, fetchExchange],
      fetch: server.fetch,
      preferGetMethod: false,
    });
  const rendering = ssrExchange({ isClient: false });
  await fetched(make(rendering));
  const client = make(ssrExchange({ isClient: true, initialState: rendering.extractData(), staleWhileRevalidate }));
  return { server, client, log: requestLog(client) };
}
