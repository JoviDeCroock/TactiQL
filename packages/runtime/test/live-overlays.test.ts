/**
 * `api.live()` and mutations: kept data shows the overlays pending now, a response requested before a mutation settled is
 * not shown over its result, and overlapping edits answered in reverse.
 */
import { effect, signal } from '@preact/signals-core';
import {
  cacheExchange,
  Client,
  fetchExchange,
  subscriptionExchange,
  type Exchange,
  type ExecutionResult,
} from '@urql/core';
import { describe, expect, it } from 'vitest';
import type { CompiledDefinition } from '../src/client.ts';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import type { OperationArtifact } from '../src/index.ts';
import { overlayCount } from '../src/optimistic.ts';
import { connect, isStale, refetch } from '../src/signals.ts';
import { tick } from './live-todos.ts';
import {
  createServer as createOptimisticServer,
  gate,
  query as optimisticQuery,
  show as showTodos,
} from './optimistic.ts';
import { until } from './scenarios.ts';

describe('api.live(): kept data shows the overlays pending now', () => {
  type Row = { id: string; done: boolean };
  const rows: CompiledDefinition = {
    arity: 1,
    artifact: optimisticQuery(
      'KeptLiveQuery',
      'query KeptLiveQuery($limit: Int) { todos(limit: $limit) { __typename id done } }',
    ),
    variables: (limit) => [{ limit }, limit],
    read: (data) => (data as { todos: Row[] }).todos,
  };
  /** The limit is read by the variables only: a change of it keeps the data, stale, without `keepPrevious`. */
  const width = signal(1);
  const widthRows: CompiledDefinition = {
    arity: 0,
    artifact: optimisticQuery(
      'KeptWidthQuery',
      'query KeptWidthQuery($limit: Int) { todos(limit: $limit) { __typename id done } }',
    ),
    variables: () => [{ limit: width.value }, undefined],
    read: (data) => (data as { todos: Row[] }).todos,
  };
  const toggle: OperationArtifact = {
    kind: 'mutation',
    name: 'KeptToggleMutation',
    id: 'kept-toggle',
    document: 'mutation KeptToggleMutation($id: ID!) { toggleTodo(id: $id) { __typename id done } }',
    typenames: ['Todo'],
    optimistic: { keys: { Todo: ['id'] } },
  };
  const changed: OperationArtifact = {
    kind: 'subscription',
    name: 'KeptChangedSubscription',
    id: 'kept-changed',
    document: 'subscription KeptChangedSubscription { todoChanged { __typename id done } }',
    typenames: ['Todo'],
    entities: { Todo: { keys: ['id'], fields: ['done'] } },
  };
  const caches = [
    ['document cache', () => cacheExchange],
    ['Graphcache', () => graphcache()],
  ] as const;

  /**
   * A live query of `t1` shown, a pending optimistic toggle of it, then something that keeps
   * the data on screen while a held request loads: `how` says what.
   */
  const scenario = async (
    cache: () => Exchange,
    how: 'keepPrevious' | 'variables' | 'failed refresh',
    outcome: 'fails' | 'succeeds',
  ) => {
    const server = createOptimisticServer();
    const answer = gate();
    const mutation = gate();
    let holding = false;
    server.hold = ({ operation }) =>
      operation === toggle.name ? mutation.promise : holding && operation !== toggle.name ? answer.promise : undefined;
    server.fail = ({ operation }) =>
      (operation === toggle.name && outcome === 'fails') ||
      (how === 'failed refresh' && holding && operation !== toggle.name);
    const api = connect(server.client(cache()));
    width.value = 1;
    const limit = signal(1);
    const live = how === 'variables' ? api.live(widthRows) : api.live(rows, limit, { keepPrevious: true });
    const text = () => showTodos((live.data.value as Row[] | undefined) ?? []);
    const stop = effect(() => void text());
    try {
      await until(() => expect(text()).toBe('t1:o'));
      const done = api.mutation(toggle, 'toggleTodo', { id: 't1' }, { optimistic: { id: 't1', done: true } }).then(
        () => 'confirmed',
        () => 'failed',
      );
      await until(() => expect(text()).toBe('t1:x'));
      holding = true;
      let refreshing: Promise<unknown> | undefined;
      if (how === 'keepPrevious') limit.value = 2;
      else if (how === 'variables') width.value = 2;
      else refreshing = refetch(live).catch(() => 'refresh failed');
      if (how !== 'failed refresh') expect(isStale(live)).toBe(true);
      expect(text()).toBe('t1:x');
      if (refreshing) {
        answer.release();
        expect(await refreshing).toBe('refresh failed');
        expect(text()).toBe('t1:x');
        holding = false;
      }
      mutation.release();
      expect(await done).toBe(outcome === 'fails' ? 'failed' : 'confirmed');
      // The data kept on screen is the server's with the overlays pending now.
      await until(() => expect(text()).toBe(outcome === 'fails' ? 't1:o' : 't1:x'));
      if (outcome === 'fails') expect(overlayCount(api.client)).toBe(0);
      if (how !== 'failed refresh') {
        expect(live.loading.value).toBe(true);
        expect(isStale(live)).toBe(true);
        answer.release();
        await until(() => expect(text()).toBe(outcome === 'fails' ? 't1:o t2:o' : 't1:x t2:o'));
      }
      await until(() => expect(overlayCount(api.client)).toBe(0));
    } finally {
      answer.release();
      mutation.release();
      stop();
      live.dispose();
    }
  };

  for (const how of ['keepPrevious', 'variables', 'failed refresh'] as const) {
    for (const outcome of ['fails', 'succeeds'] as const) {
      it.each(caches)(`${how}: a mutation that ${outcome} while the data is kept (%s)`, async (_name, cache) => {
        await scenario(cache, how, outcome);
      });
    }
  }

  it.each(caches)(
    'keepPrevious: a subscription event patches the data kept while the new argument loads (%s)',
    async (_name, cache) => {
      const server = createOptimisticServer();
      const answer = gate();
      server.hold = ({ variables }) => (variables.limit === 2 ? answer.promise : undefined);
      let sink: { next(result: ExecutionResult): void } | undefined;
      const api = connect(
        server.client(
          cache(),
          subscriptionExchange({
            forwardSubscription: () => ({ subscribe: (observer) => ((sink = observer), { unsubscribe: () => {} }) }),
          }),
        ),
      );
      const limit = signal(1);
      const live = api.live(rows, limit, { keepPrevious: true });
      const text = () => showTodos((live.data.value as Row[] | undefined) ?? []);
      const stop = effect(() => void text());
      const events = (api.subscription(changed, 'todoChanged') as AsyncIterable<Row>)[Symbol.asyncIterator]();
      try {
        await until(() => expect(text()).toBe('t1:o'));
        const event = events.next();
        limit.value = 2;
        expect(isStale(live)).toBe(true);
        await until(() => expect(sink).toBeDefined());
        sink!.next({ data: { todoChanged: { __typename: 'Todo', id: 't1', done: true } } });
        expect((await event).value).toEqual({ __typename: 'Todo', id: 't1', done: true });
        await until(() => expect(text()).toBe('t1:x'));
        expect(isStale(live)).toBe(true);
      } finally {
        answer.release();
        void events.return?.();
        stop();
        live.dispose();
      }
    },
  );

  it.each(caches)(
    "api.watch: the previous argument's data kept while another loads takes back a failed optimistic value (%s)",
    async (_name, cache) => {
      const server = createOptimisticServer();
      const answer = gate();
      const mutation = gate();
      server.hold = ({ operation, variables }) =>
        operation === toggle.name ? mutation.promise : variables.limit === 2 ? answer.promise : undefined;
      server.fail = ({ operation }) => operation === toggle.name;
      const api = connect(server.client(cache()));
      const texts: string[] = [];
      const watching = api.watch(rows, 1, (state: { data?: unknown }) =>
        texts.push(showTodos((state.data as Row[] | undefined) ?? [])),
      );
      try {
        await until(() => expect(texts.at(-1)).toBe('t1:o'));
        const done = api
          .mutation(toggle, 'toggleTodo', { id: 't1' }, { optimistic: { id: 't1', done: true } })
          .catch(() => 'failed');
        await until(() => expect(texts.at(-1)).toBe('t1:x'));
        watching.update(2);
        expect(texts.at(-1)).toBe('t1:x');
        mutation.release();
        expect(await done).toBe('failed');
        await until(() => expect(texts.at(-1)).toBe('t1:o'));
        answer.release();
        await until(() => expect(texts.at(-1)).toBe('t1:o t2:o'));
      } finally {
        answer.release();
        mutation.release();
        watching();
      }
    },
  );

  it.each(caches)(
    'api.watch: an optimistic value brings back no data from before an argument that sends nothing (%s)',
    async (_name, cache) => {
      const server = createOptimisticServer();
      const answer = gate();
      server.hold = ({ operation, variables }) =>
        operation !== toggle.name && variables.limit === 2 ? answer.promise : undefined;
      const api = connect(server.client(cache()));
      // `defineQuery((query, limit: number | null) => (limit ? query.todos({ limit }) : null))`.
      const maybe = {
        ...rows,
        artifact: { ...rows.artifact, skip: { root: 'Query', unless: [['on']] } },
        variables: (limit: unknown) => [{ ...rows.variables(limit)[0], on: !!limit }, limit] as const,
        read: (data: unknown, limit: unknown) => (limit ? rows.read(data, limit) : null),
      };
      const seen: (string | null | undefined)[] = [];
      const watching = api.watch(maybe as never, 1 as never, (state: { data?: unknown }) =>
        seen.push(state.data ? showTodos(state.data as Row[]) : (state.data as null | undefined)),
      );
      try {
        await until(() => expect(seen.at(-1)).toBe('t1:o'));
        watching.update(null as never);
        expect(seen.at(-1)).toBeNull();
        seen.length = 0;
        watching.update(2 as never);
        await api.mutation(toggle, 'toggleTodo', { id: 't1' }, { optimistic: { id: 't1', done: true } });
        expect(new Set(seen)).toEqual(new Set([null]));
        answer.release();
        await until(() => expect(seen.at(-1)).toMatch(/^t1:. t2:o$/));
      } finally {
        answer.release();
        watching();
      }
    },
  );

  it.each(caches)(
    'unwatched: the data kept for a new argument takes back a failed optimistic value (%s)',
    async (_name, cache) => {
      const server = createOptimisticServer();
      const mutation = gate();
      server.hold = ({ operation }) => (operation === toggle.name ? mutation.promise : undefined);
      server.fail = ({ operation }) => operation === toggle.name;
      const api = connect(server.client(cache()));
      const limit = signal(1);
      const live = api.live(rows, limit, { keepPrevious: true });
      const text = () => showTodos((live.data.value as Row[] | undefined) ?? []);
      const stop = effect(() => void text());
      await until(() => expect(text()).toBe('t1:o'));
      const done = api
        .mutation(toggle, 'toggleTodo', { id: 't1' }, { optimistic: { id: 't1', done: true } })
        .catch(() => 'failed');
      await until(() => expect(text()).toBe('t1:x'));
      stop();
      await tick();
      // Nothing observes it: a read shows the argument's data, kept, for an argument nothing is cached for.
      limit.value = 3;
      expect(text()).toBe('t1:x');
      expect(isStale(live)).toBe(true);
      mutation.release();
      expect(await done).toBe('failed');
      expect(text()).toBe('t1:o');
      live.dispose();
    },
  );
});

describe('a response requested before a mutation settled', () => {
  type Todo = { done: boolean };
  const pending: CompiledDefinition = {
    arity: 0,
    artifact: {
      kind: 'query',
      name: 'PendingTodoQuery',
      id: 'pending-todo',
      document: 'query PendingTodoQuery { todo { __typename id done } }',
      typenames: ['Todo'],
    },
    variables: () => [{}, undefined],
    read: (data) => (data as { todo: Todo }).todo,
  };
  const toggle: OperationArtifact = {
    kind: 'mutation',
    name: 'ConfirmTodoMutation',
    id: 'confirm-todo',
    document: 'mutation ConfirmTodoMutation { toggleTodo { __typename id done } }',
    typenames: ['Todo'],
    entities: { Todo: { keys: ['id'], fields: ['done'] } },
    optimistic: { keys: { Todo: ['id'] } },
  };
  const caches = [
    ['document cache', () => cacheExchange],
    ['Graphcache', () => graphcache()],
  ] as const;
  /**
   * A response whose body arrives a while after its headers, as over a real network (the
   * Next.js server's requests to its own route): urql delivers the answer once it is all in.
   */
  const bodyLater = (response: Response) =>
    new Response(
      new ReadableStream({
        async start(controller) {
          const text = await response.text();
          await new Promise((resolve) => setTimeout(resolve, 15));
          controller.enqueue(new TextEncoder().encode(text));
          controller.close();
        },
      }),
      { headers: response.headers },
    );
  /** The first query is held until `release()`; the server answers it with the state it had when it arrived. */
  const setup = (cache: () => Exchange, slowBodies = false) => {
    const answer = (response: Response) => (slowBodies ? bodyLater(response) : response);
    const server = { queries: 0, archived: false, fails: false, release: () => {} };
    const first = new Promise<void>((resolve) => (server.release = resolve));
    const todo = (done: boolean) => ({ __typename: 'Todo', id: 't1', done });
    const api = connect({
      url: 'http://localhost/graphql',
      exchanges: [cache(), fetchExchange],
      preferGetMethod: false,
      fetch: async (_url, init) => {
        if (JSON.parse(String(init?.body)).operationName === toggle.name) {
          server.archived = true;
          return answer(Response.json({ data: { toggleTodo: todo(server.archived) } }));
        }
        const snapshot = todo(server.archived);
        if (++server.queries === 1) await first;
        if (server.fails) return Response.json({ data: null, errors: [{ message: 'Unavailable' }] });
        return answer(Response.json({ data: { todo: snapshot } }));
      },
    });
    const mutate = () =>
      api.mutation(toggle, 'toggleTodo', {}, { optimistic: { id: 't1', done: true }, refetch: false });
    return { server, api, mutate };
  };

  it.each([
    ...caches.map(([name, cache]) => [name, cache, false] as const),
    ...caches.map(([name, cache]) => [`${name}, bodies after their headers`, cache, true] as const),
  ])(
    'api.fetch after a mutation settled asks once: its request went out after it (%s)',
    async (_name, cache, slowBodies) => {
      const { server, api } = setup(cache, slowBodies);
      server.release();
      expect(((await api.fetch(pending)) as Todo).done).toBe(false);
      await api.mutation(toggle, 'toggleTodo', {}, { refetch: false });
      expect(((await api.fetch(pending)) as Todo).done).toBe(true);
      await api.mutation(toggle, 'toggleTodo', {}, { optimistic: { id: 't1', done: true }, refetch: false });
      expect(((await api.fetch(pending)) as Todo).done).toBe(true);
      expect(server.queries).toBe(3);
    },
  );

  it.each(caches)(
    "a live query's first load never shows data older than the mutation's result (%s)",
    async (_name, cache) => {
      const { server, api, mutate } = setup(cache);
      const live = api.live(pending);
      const done = () => (live.data.value as Todo | undefined)?.done;
      const seen: (boolean | undefined)[] = [];
      const stop = effect(() => void seen.push(done()));
      try {
        await until(() => expect(server.queries).toBe(1));
        expect(done()).toBeUndefined();
        await mutate();
        server.release();
        await until(() => expect(live.loading.peek()).toBe(false));
        await until(() => expect(overlayCount(api.client)).toBe(0));
        await until(() => expect(done()).toBe(true));
        expect(seen).not.toContain(false);
      } finally {
        server.release();
        stop();
        live.dispose();
      }
    },
  );

  // A first load that failed is on its way no more: the live query that failed keeps no overlay for good.
  it.each(caches)(
    'a live query whose first load fails lets go of the overlay a mutation held over it meanwhile (%s)',
    async (_name, cache) => {
      const { server, api, mutate } = setup(cache);
      server.fails = true;
      const live = api.live(pending);
      const stop = effect(() => void live.data.value);
      try {
        await until(() => expect(server.queries).toBe(1));
        await mutate();
        // The first load is on its way: its answer may be from before the mutation, the overlay holds over it.
        expect(overlayCount(api.client)).toBe(1);
        server.release();
        await until(() => expect(live.error.value?.message).toContain('Unavailable'));
        await until(() => expect(overlayCount(api.client)).toBe(0));
      } finally {
        server.release();
        stop();
        live.dispose();
      }
    },
  );

  it.each(caches)(
    "api.watch's first state never shows data older than the mutation's result (%s)",
    async (_name, cache) => {
      const { server, api, mutate } = setup(cache);
      const seen: (boolean | undefined)[] = [];
      const stop = api.watch(pending, (state: { data?: unknown }) => seen.push((state.data as Todo | undefined)?.done));
      try {
        await until(() => expect(server.queries).toBe(1));
        await mutate();
        server.release();
        await until(() => expect(seen.at(-1)).toBe(true));
        await until(() => expect(overlayCount(api.client)).toBe(0));
        expect(seen).not.toContain(false);
      } finally {
        server.release();
        stop();
      }
    },
  );

  it.each(caches)("api.fetch resolves with data no older than the mutation's result (%s)", async (_name, cache) => {
    const { server, api, mutate } = setup(cache);
    const fetching = api.fetch(pending);
    await until(() => expect(server.queries).toBe(1));
    await mutate();
    server.release();
    expect(await fetching).toEqual({ __typename: 'Todo', id: 't1', done: true });
  });
});

/**
 * Two edits of one object, the second answered first: once both have answered, the
 * live query shows the server's last word and no overlay is left. With a refetch that is
 * what the server holds; with `refetch: false` nothing tells the order the server ran them
 * in, and the second edit's value stays (its overlay, while it is shown): the first edit's
 * late answer does not show over it.
 */
describe('api.live(): two overlapping edits answered in reverse', () => {
  const definition: CompiledDefinition = {
    arity: 0,
    artifact: {
      kind: 'query',
      name: 'OverlappingEditsQuery',
      id: 'overlapping-edits',
      document: 'query OverlappingEditsQuery { todo { __typename id done } }',
      typenames: ['Todo'],
    },
    variables: () => [{}, undefined],
    read: (data) => (data as { todo: { done: boolean } }).todo,
  };
  const edit: OperationArtifact = {
    kind: 'mutation',
    name: 'SetDoneMutation',
    id: 'set-done',
    document: 'mutation SetDoneMutation($done: Boolean!) { setDone(done: $done) { __typename id done } }',
    typenames: ['Todo'],
    entities: { Todo: { keys: ['id'], fields: ['done'] } },
    optimistic: { keys: { Todo: ['id'] } },
  };
  const gate = () => {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => (release = resolve));
    return { wait, release };
  };
  describe.each([
    ['document cache', () => cacheExchange],
    ['Graphcache', () => graphcache()],
  ] as const)('%s', (cacheName, cache) => {
    it.each([
      ['run as called, the default refetch', undefined, false],
      ['run as called, refetch: false', false, false],
      ["run as called, refetch: ['Todo']", ['Todo'], false],
      ['run as answered, the default refetch', undefined, true],
      ['run as answered, refetch: false', false, true],
      ["run as answered, refetch: ['Todo']", ['Todo'], true],
    ] as const)('settles on the last word (%s)', async (_mode, refetchOption, runOnReply) => {
      const replies = [gate(), gate()];
      const orders: boolean[] = [];
      let serverValue = false;
      const todo = (done: boolean) => ({ __typename: 'Todo', id: 't1', done });
      const client = new Client({
        url: 'http://localhost/graphql',
        exchanges: [cache(), fetchExchange],
        preferGetMethod: false,
        fetch: async (_url, init) => {
          const input = JSON.parse(String(init?.body)) as { operationName: string; variables: { done: boolean } };
          if (input.operationName === edit.name) {
            const index = orders.push(input.variables.done) - 1;
            if (!runOnReply) serverValue = input.variables.done;
            await replies[index]!.wait;
            if (runOnReply) serverValue = input.variables.done;
            return Response.json({ data: { setDone: todo(input.variables.done) } });
          }
          return Response.json({ data: { todo: todo(serverValue) } });
        },
      });
      const api = connect(client);
      const live = api.live(definition);
      const shown = () => (live.data.value as { done: boolean } | undefined)?.done;
      const stop = effect(() => void shown());
      const pending: Promise<unknown>[] = [];
      const start = (done: boolean) =>
        api.mutation(edit, 'setDone', { done }, {
          optimistic: { id: 't1', done },
          ...(refetchOption === undefined ? {} : { refetch: refetchOption }),
        } as never);
      try {
        await until(() => expect(shown()).toBe(false));
        pending.push(start(true));
        await until(() => expect(orders).toEqual([true]));
        expect(shown()).toBe(true);
        pending.push(start(false));
        await until(() => expect(orders).toEqual([true, false]));
        expect(shown()).toBe(false);
        replies[1]!.release();
        await pending[1];
        expect(shown()).toBe(false);
        replies[0]!.release();
        await pending[0];
        expect(serverValue).toBe(runOnReply);
        // Without a refetch, the last edit's value: the second's.
        const last = refetchOption === false ? false : serverValue;
        const overlays = refetchOption === false ? 1 : 0;
        await until(() =>
          expect({ shown: shown(), overlays: overlayCount(client) }).toEqual({ shown: last, overlays }),
        );
      } finally {
        for (const reply of replies) reply.release();
        stop();
        live.dispose();
        await Promise.allSettled(pending);
      }
    });
  });
});
