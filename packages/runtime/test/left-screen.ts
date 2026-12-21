/**
 * A screen that left the tree asks nothing: once the commit that removes a list with its
 * Details is in, nothing re-executes their queries, whatever would (urql's document cache
 * after a mutation's or a subscription's result, a rule that asks a query again, a poll that
 * comes due). React runs a removed component's layout cleanups in the commit and its passive
 * ones (where urql's hook unsubscribes) later, in a task of its own: a result that arrives in
 * between found the queries still subscribed and asked them again.
 *
 * The window is made every time, not hoped for: the screen that replaces the list spins in its
 * render for longer than React's time slice, so React's scheduler yields after the commit and
 * runs the passive cleanups in a later task, and that screen releases what arrives in its
 * layout effect (in the commit). The server's answers come in microtasks (a response whose
 * text is a resolved promise), so they are all in before that later task. The first test says
 * the order held: committed, then the result, then the passive effects. A poll's timer is run
 * by hand (`pollTimers`), in that commit.
 *
 * The same scenarios run in React and Preact (`react-left-screen.test.ts`,
 * `preact-left-screen.test.ts`). Preact (11) runs a removed component's layout cleanups as it
 * unmounts it and defers its passive ones until after paint, as React does: a poll that comes
 * due in between asked there too. Its mutation cases passed before the fix as well.
 */
import { Client, cacheExchange, fetchExchange, subscriptionExchange, type Exchange } from '@urql/core';
import { buildSchema, execute, parse } from 'graphql';
import { pipe, subscribe } from 'wonka';
import { afterEach, describe, expect, it } from 'vitest';
import type { OperationArtifact } from '../src/index.ts';
import { gate, steady, until, type View } from './scenarios.ts';

export interface LeftScreenBindings {
  Provider: unknown;
  QueryBoundary: unknown;
  startQuery: unknown;
  startMutation: unknown;
  startSubscription: unknown;
}

export interface LeftScreenHooks {
  useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
  useLayoutEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
  /** React's `<Activity>`, where the view library has one. */
  Activity?: unknown;
}

const schema = buildSchema(`
  type Query { node(id: ID!): Node todos: [Todo!]! }
  interface Node { id: ID! }
  type Todo implements Node { id: ID! text: String! author: String! }
  type Mutation { addTodo(text: String!): Todo! }
  type Subscription { todoChanged: Todo! }
`);

const listQuery: OperationArtifact = {
  kind: 'query', name: 'left_ListQuery', id: 'left-list',
  document: 'query left_ListQuery { todos { __typename id text } }',
  typenames: ['Todo'],
};
/** The list with the rule's lists: a Todo in a mutation's result has an open place in it (`list of Todo`), so the rule asks it again. */
const listRuled: OperationArtifact = { ...listQuery, open: ['[Todo]'] };
const detailsQuery: OperationArtifact = {
  kind: 'query', name: 'left_DetailsQuery', id: 'left-details',
  document: 'query left_DetailsQuery($id: ID!) { node(id: $id) { __typename id ... on Todo { __typename author id } } }',
  typenames: ['Todo'],
};
const addTodo: OperationArtifact = {
  kind: 'mutation', name: 'left_AddMutation', id: 'left-add',
  document: 'mutation left_AddMutation($text: String!) { addTodo(text: $text) { __typename id text } }',
  typenames: ['Todo'],
};
const changed: OperationArtifact = {
  kind: 'subscription', name: 'left_ChangedSubscription', id: 'left-changed',
  document: 'subscription left_ChangedSubscription { todoChanged { __typename id text } }',
  typenames: ['Todo'],
};

type Request = { operation: string; variables: Record<string, unknown> };

/** A response urql reads in microtasks: its text is a resolved promise (a real Response's body may take a task). */
const respond = (body: unknown) => ({
  status: 200,
  statusText: 'OK',
  headers: new Headers({ 'Content-Type': 'application/json' }),
  text: () => Promise.resolve(JSON.stringify(body)),
}) as unknown as Response;

function createServer() {
  const server = {
    todos: [{ id: 't1', text: 'one', author: 'Ada' }, { id: 't2', text: 'two', author: 'Grace' }],
    requests: [] as Request[],
    /** An answer waits on this after it is computed. */
    hold: (_request: Request): Promise<void> | undefined => undefined,
    /** Pushes a subscription event to every subscriber. */
    push: (_todo: { id: string; text: string }) => {},
    /** How many subscriptions are open. */
    subscribers: () => 0,
    client(): Client {
      const sinks: { next(value: unknown): void }[] = [];
      server.push = (todo) => sinks.forEach((sink) => sink.next({ data: { todoChanged: { __typename: 'Todo', ...todo } } }));
      server.subscribers = () => sinks.length;
      const events: Exchange = subscriptionExchange({
        forwardSubscription: () => ({
          subscribe(sink: { next(value: unknown): void }) {
            sinks.push(sink);
            return { unsubscribe: () => void sinks.splice(sinks.indexOf(sink), 1) };
          },
        }),
      });
      return new Client({ url: 'http://localhost/graphql', exchanges: [cacheExchange, events, fetchExchange], fetch, preferGetMethod: false });
    },
  };
  let added = 0;
  const rootValue = {
    todos: () => server.todos,
    node: ({ id }: { id: string }) => server.todos.find((todo) => todo.id === id) ?? null,
    addTodo: ({ text }: { text: string }) => {
      const todo = { id: `n${++added}`, text, author: 'Linus' };
      server.todos = [...server.todos, todo];
      return todo;
    },
  };
  const fetch = async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as { query: string; operationName: string; variables?: Record<string, unknown> };
    const request = { operation: body.operationName, variables: body.variables ?? {} };
    server.requests.push(request);
    const result = await execute({ schema, document: parse(body.query), rootValue, variableValues: request.variables, typeResolver: () => 'Todo' });
    const answer = JSON.parse(JSON.stringify(result));
    await server.hold(request);
    return respond(answer);
  };
  return server;
}

/** How many of the client's queries are open: started and not torn down yet, as the client's operations show them. */
function openQueries(client: Client): () => number {
  const open = new Set<number>();
  pipe(client.operations$, subscribe((operation) => {
    if (operation.kind === 'query') open.add(operation.key);
    else if (operation.kind === 'teardown') open.delete(operation.key);
  }));
  return () => open.size;
}

/** Longer than React's time slice (5 ms): the scheduler yields after the commit, and runs the passive effects in a later task. */
const SLICE = 20;
const spin = () => {
  const end = performance.now() + SLICE;
  while (performance.now() < end);
};

/** A poll's interval: an hour, so no tick of it comes due by itself in a test. */
const POLL = 3_600_000;

/**
 * Drives the poll's timer by hand: a timer of at least half `POLL` is kept, not started, and
 * `fire()` runs the ones not cleared. Every other timer runs as usual.
 */
function pollTimers() {
  const set = globalThis.setTimeout;
  const clear = globalThis.clearTimeout;
  const pending = new Map<object, () => void>();
  globalThis.setTimeout = ((callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
    if (typeof delay !== 'number' || delay < POLL / 2) return set(callback, delay, ...args);
    const handle = {};
    pending.set(handle, () => callback(...args));
    return handle;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((handle?: unknown) => {
    if (!(typeof handle === 'object' && handle !== null && pending.delete(handle))) clear(handle as Parameters<typeof clearTimeout>[0]);
  }) as typeof clearTimeout;
  return {
    /** How many poll timers are set and not cleared. */
    pending: () => pending.size,
    fire() {
      const due = [...pending.values()];
      pending.clear();
      for (const tick of due) tick();
    },
    restore() {
      globalThis.setTimeout = set;
      globalThis.clearTimeout = clear;
    },
  };
}

export function leftScreenScenarios(view: View, bindings: LeftScreenBindings, hooks: LeftScreenHooks): void {
  const { h } = view;
  const startQuery = bindings.startQuery as (artifact: OperationArtifact, variables?: Record<string, unknown>, options?: { pollInterval?: number }) => any;
  const startSubscription = bindings.startSubscription as () => (artifact: OperationArtifact, field: string, variables: Record<string, unknown>, reducer: undefined, options: { refetch: string[] }) => unknown;
  type Mutate = (artifact: OperationArtifact, field: string, variables: Record<string, unknown>) => Promise<unknown>;
  const seen = { mutate: undefined as unknown as Mutate };

  function Details({ todo, poll }: { todo: { id: string; text: string }; poll?: number }) {
    const more = startQuery(detailsQuery, { id: todo.id }, poll ? { pollInterval: poll } : undefined);
    return h('p', null, `${todo.text}: ${more.node.author}`);
  }
  /** The list, each row's Details under a boundary of its own. */
  function List({ artifact = listQuery, details = true, poll }: { artifact?: OperationArtifact; details?: boolean; poll?: number }) {
    const data = startQuery(artifact) as { todos: { id: string; text: string }[] };
    seen.mutate = (bindings.startMutation as () => Mutate)();
    return h('div', null, ...data.todos.map((todo) => (details
      ? h(bindings.QueryBoundary, { key: todo.id, pending: 'waiting;' }, h(Details, { todo, poll }))
      : h('p', { key: todo.id }, `${todo.text};`))));
  }
  /** A component that stays: it starts the mutation, and holds the subscription. */
  function Writer() {
    seen.mutate = (bindings.startMutation as () => Mutate)();
    return null;
  }
  /** Each event asks the queries of Todo again (`refetch`): a subscription patches and asks nothing otherwise. */
  function Watcher() {
    startSubscription()(changed, 'todoChanged', {}, undefined, { refetch: ['Todo'] });
    return null;
  }
  /** The screen that replaces the list: it spins past React's slice, and `onCommit` runs in its layout effect. */
  function Elsewhere({ onCommit, trace }: { onCommit: () => void; trace: string[] }) {
    spin();
    hooks.useLayoutEffect(() => {
      trace.push('committed');
      onCommit();
    }, []);
    hooks.useEffect(() => void trace.push('passive'), []);
    return h('p', null, 'elsewhere');
  }
  const render = (client: Client, ...tree: unknown[]) => view.render(h(bindings.Provider, { value: client }, h(bindings.QueryBoundary, { pending: 'loading' }, ...tree)));
  const asked = (server: ReturnType<typeof createServer>, from = 0) => server.requests.slice(from).map((request) => `${request.operation} ${JSON.stringify(request.variables)}`);
  /** The queries asked from `from` on (the mutation's own request leaves whenever urql sends it). */
  const queried = (server: ReturnType<typeof createServer>, from = 0) => asked(server, from).filter((line) => !line.startsWith(addTodo.name));
  const LIST = 'left_ListQuery {}';
  const T1 = 'left_DetailsQuery {"id":"t1"}';
  const T2 = 'left_DetailsQuery {"id":"t2"}';

  let timers: ReturnType<typeof pollTimers> | undefined;
  afterEach(() => {
    view.unmount();
    timers?.restore();
    timers = undefined;
  });

  /**
   * Shows `tree` (with the Writer and the Watcher beside it), then replaces it with Elsewhere,
   * which runs `inWindow` in its commit; waits until the client let go of every query, then holds
   * that nothing was asked from the commit on. Returns the trace, for the order it says.
   */
  async function leave(server: ReturnType<typeof createServer>, tree: unknown, shows: string, before: (client: Client) => (() => void) | Promise<() => void>) {
    const client = server.client();
    const open = openQueries(client);
    render(client, h(Writer, null), h(Watcher, null), tree);
    await until(() => expect(view.text()).toBe(shows));
    const inWindow = await before(client);
    const trace: string[] = [];
    let from = Infinity;
    render(client, h(Writer, null), h(Watcher, null), h(Elsewhere, { trace, onCommit: () => {
      from = server.requests.length;
      inWindow();
    } }));
    await until(() => expect(view.text()).toBe('elsewhere'));
    await until(() => expect(trace).toContain('passive'));
    await until(() => expect(open()).toBe(0));
    await steady(() => expect(queried(server, from)).toEqual([]));
    return trace;
  }

  describe('a screen that left asks nothing in the window between its commit and its passive cleanup', () => {
    it("a mutation's result: neither the list nor its Details are asked again", async () => {
      const server = createServer();
      const answer = gate();
      server.hold = (request) => (request.operation === addTodo.name ? answer.promise : undefined);
      let settled: Promise<unknown> | undefined;
      const order: string[] = [];
      const trace = await leave(server, h(List, null), 'one: Adatwo: Grace', () => {
        settled = seen.mutate(addTodo, 'addTodo', { text: 'three' }).then(() => void order.push('settled'));
        return () => answer.release();
      });
      await settled;
      // The result came in the window: after the commit, before the passive effects.
      expect([...trace.slice(0, 1), ...order, ...trace.slice(1)]).toEqual(['committed', 'settled', 'passive']);
    });

    it("a mutation's result: the list alone (a query not asked by a key) is not asked again", async () => {
      const server = createServer();
      const answer = gate();
      server.hold = (request) => (request.operation === addTodo.name ? answer.promise : undefined);
      await leave(server, h(List, { details: false }), 'one;two;', () => {
        void seen.mutate(addTodo, 'addTodo', { text: 'three' });
        return () => answer.release();
      });
    });

    it('a query the rule asks again after a mutation (a list of Todo is open in it) is not asked', async () => {
      const server = createServer();
      const answer = gate();
      server.hold = (request) => (request.operation === addTodo.name ? answer.promise : undefined);
      await leave(server, h(List, { artifact: listRuled, details: false }), 'one;two;', () => {
        void seen.mutate(addTodo, 'addTodo', { text: 'three' });
        return () => answer.release();
      });
    });

    it('a poll that comes due while the list shows asks its Details again (what the next test counts on)', async () => {
      const server = createServer();
      timers = pollTimers();
      render(server.client(), h(List, { poll: POLL }));
      await until(() => expect(view.text()).toBe('one: Adatwo: Grace'));
      await until(() => expect(timers!.pending()).toBe(2));
      await steady(() => expect(queried(server)).toEqual([LIST, T1, T2]));
      timers.fire();
      await steady(() => expect(queried(server).slice(3).sort()).toEqual([T1, T2]));
    });

    it('a poll that comes due is not sent (its timer run by hand in the commit)', async () => {
      const server = createServer();
      timers = pollTimers();
      await leave(server, h(List, { poll: POLL }), 'one: Adatwo: Grace', async () => {
        await until(() => expect(timers!.pending()).toBe(2));
        return () => timers!.fire();
      });
    });

    it("a subscription's event while the list shows asks it again (what the next test counts on)", async () => {
      const server = createServer();
      const client = server.client();
      render(client, h(Writer, null), h(Watcher, null), h(List, null));
      await until(() => expect(view.text()).toBe('one: Adatwo: Grace'));
      await steady(() => expect(queried(server)).toEqual([LIST, T1, T2]));
      await until(() => expect(server.subscribers()).toBe(1));
      server.push({ id: 't1', text: 'one!' });
      await steady(() => expect(queried(server).slice(3).sort()).toEqual([LIST, T1, T2].sort()));
    });

    it("a subscription's event: the queries of its type are not asked again", async () => {
      const server = createServer();
      await leave(server, h(List, null), 'one: Adatwo: Grace', () => () => server.push({ id: 't1', text: 'one!' }));
    });
  });

  describe('what a screen that is shown keeps', () => {
    it('a screen shown again under a new key in the same commit hands its query over: nothing asked between, and a mutation in that commit asks it once', async () => {
      const server = createServer();
      const client = server.client();
      const answer = gate();
      server.hold = (request) => (request.operation === addTodo.name ? answer.promise : undefined);
      const open = openQueries(client);
      function Screen({ onCommit }: { onCommit?: () => void }) {
        hooks.useLayoutEffect(() => onCommit?.(), []);
        return h(List, { details: false });
      }
      render(client, h(Writer, null), h(Screen, { key: 'a' }));
      await until(() => expect(view.text()).toBe('one;two;'));
      expect(asked(server)).toEqual([LIST]);
      const settled = seen.mutate(addTodo, 'addTodo', { text: 'three' });
      render(client, h(Writer, null), h(Screen, { key: 'b', onCommit: () => answer.release() }));
      await settled;
      await until(() => expect(view.text()).toBe('one;two;three;'));
      await steady(() => expect(asked(server)).toEqual([LIST, 'left_AddMutation {"text":"three"}', LIST]));
      expect(open()).toBe(1);
    });

    it('under StrictMode: one request per query, and a mutation asks each shown query once', async () => {
      const server = createServer();
      const client = server.client();
      const answer = gate();
      server.hold = (request) => (request.operation === addTodo.name ? answer.promise : undefined);
      view.render(h(view.StrictMode, null, h(bindings.Provider, { value: client }, h(bindings.QueryBoundary, { pending: 'loading' }, h(Writer, null), h(List, null)))));
      await until(() => expect(view.text()).toBe('one: Adatwo: Grace'));
      await steady(() => expect(asked(server)).toEqual([LIST, T1, T2]));
      const settled = seen.mutate(addTodo, 'addTodo', { text: 'three' });
      answer.release();
      await settled;
      await until(() => expect(view.text()).toBe('one: Adatwo: Gracethree: Linus'));
      await steady(() => expect(asked(server).slice(4).sort()).toEqual([LIST, T1, T2, 'left_DetailsQuery {"id":"n1"}'].sort()));
    });

    it('a screen a boundary hides while it suspends again keeps its data and asks what a mutation changed once it shows again', async () => {
      const server = createServer();
      const client = server.client();
      const answer = gate();
      server.hold = (request) => (request.operation === addTodo.name ? answer.promise : undefined);
      let suspend: Promise<void> | undefined;
      function Maybe() {
        if (suspend) throw suspend;
        return null;
      }
      const tree = (key: number) => view.render(h(bindings.Provider, { value: client },
        h(Writer, null),
        h(view.Suspense, { fallback: 'hidden;' }, h(List, { details: false }), h(Maybe, { key }))));
      tree(0);
      await until(() => expect(view.text()).toBe('one;two;'));
      const shown = gate();
      suspend = shown.promise;
      tree(1);
      await until(() => expect(view.text()).toContain('hidden;'));
      const from = server.requests.length;
      const settled = seen.mutate(addTodo, 'addTodo', { text: 'three' });
      answer.release();
      await settled;
      // Hidden: what the mutation changed waits for the screen.
      await steady(() => expect(asked(server, from)).toEqual(['left_AddMutation {"text":"three"}']));
      suspend = undefined;
      shown.release();
      // Shown again with its data at once, then what the mutation changed, asked once.
      await until(() => expect(view.text()).toContain('one;two;'));
      await until(() => expect(view.text()).toBe('one;two;three;'));
      await steady(() => expect(asked(server, from)).toEqual(['left_AddMutation {"text":"three"}', LIST]));
    });

    it('a screen a boundary hides while it suspends again and that is torn down hidden asks nothing of what a mutation changed', async () => {
      const server = createServer();
      const client = server.client();
      const open = openQueries(client);
      const answer = gate();
      server.hold = (request) => (request.operation === addTodo.name ? answer.promise : undefined);
      const shown = gate();
      let suspend: Promise<void> | undefined;
      function Maybe() {
        if (suspend) throw suspend;
        return null;
      }
      const tree = (key: number) => view.render(h(bindings.Provider, { value: client },
        h(Writer, null),
        h(view.Suspense, { fallback: 'hidden;' }, h(List, { details: false }), h(Maybe, { key }))));
      tree(0);
      await until(() => expect(view.text()).toBe('one;two;'));
      suspend = shown.promise;
      tree(1);
      await until(() => expect(view.text()).toContain('hidden;'));
      const from = server.requests.length;
      const settled = seen.mutate(addTodo, 'addTodo', { text: 'three' });
      answer.release();
      await settled;
      view.render(h(bindings.Provider, { value: client }, h(Writer, null), h('p', null, 'elsewhere')));
      await until(() => expect(view.text()).toBe('elsewhere'));
      await until(() => expect(open()).toBe(0));
      shown.release();
      await steady(() => expect(asked(server, from)).toEqual(['left_AddMutation {"text":"three"}']));
    });

    it.skipIf(!hooks.Activity)('a screen <Activity mode="hidden"> hides keeps its data and asks what a mutation changed once it shows again', async () => {
      const server = createServer();
      const client = server.client();
      const answer = gate();
      server.hold = (request) => (request.operation === addTodo.name ? answer.promise : undefined);
      // Its layout effects say when React hid it (`hidden`) and showed it again: the render that hides it commits later.
      const trace: string[] = [];
      function Shown() {
        hooks.useLayoutEffect(() => {
          trace.push('shown');
          return () => void trace.push('hidden');
        }, []);
        return null;
      }
      const tree = (mode: 'visible' | 'hidden') => view.render(h(bindings.Provider, { value: client },
        h(bindings.QueryBoundary, { pending: 'loading' }, h(Writer, null), h(hooks.Activity, { mode }, h(List, { details: false }), h(Shown, null)))));
      tree('visible');
      await until(() => expect(view.text()).toBe('one;two;'));
      tree('hidden');
      await until(() => expect(trace.at(-1)).toBe('hidden'));
      const from = server.requests.length;
      const settled = seen.mutate(addTodo, 'addTodo', { text: 'three' });
      answer.release();
      await settled;
      await steady(() => expect(asked(server, from)).toEqual(['left_AddMutation {"text":"three"}']));
      tree('visible');
      await until(() => expect(view.text()).toBe('one;two;three;'));
      await steady(() => expect(asked(server, from)).toEqual(['left_AddMutation {"text":"three"}', LIST]));
    });
  });
}
