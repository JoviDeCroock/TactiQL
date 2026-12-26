/**
 * Subscription events on screen: they patch what shows their objects and ask nothing unless the
 * subscription names types; a subscription's `insert` and `remove`; and an event of the previous
 * variables' stream. Run by `suite.ts`.
 */
import { cacheExchange, subscriptionExchange } from '@urql/core';
import { expect, vi } from 'vitest';
import { connect } from '../../src/client.ts';
import { temporaryId, type OperationArtifact } from '../../src/index.ts';
import { insertItemsCopied, insertKeysComputed, insertsLookedAt } from '../../src/list-overlays.ts';
import { overlayCount } from '../../src/optimistic.ts';
import { createServer, gate, show, sleep } from '../optimistic.ts';
import { until } from '../scenarios.ts';
import { addTodo, changed, events, setDone, type Todo, todosQuery } from './artifacts.ts';
import type { CacheSuite } from './suite.ts';

export function subscriptionEvents(suite: CacheSuite): void {
  const {
    view,
    h,
    it,
    describe,
    startQuery,
    startSubscription,
    app,
    seen,
    Todos,
    First,
    Bounded,
    Mutator,
    Events,
    start,
    text,
    list,
    plain,
    ALL,
    caches,
  } = suite;
  it('patches the screen with subscription events and refetches nothing, unless the subscription names types', async () => {
    const server = createServer();
    const transport = events();
    const client = start(
      server.client(cacheExchange, transport.exchange),
      h(Todos, { key: 'todos' }),
      h(Events, { key: 'events' }),
    );
    await until(() => expect(text()).toBe(`${ALL}event -`));
    await until(() => expect(transport.sinks).toHaveLength(1));
    transport.push({ id: 't2', done: true });
    await until(() => expect(text()).toBe('t1:o t2:x t3:o t4:o t5:oevent t2:x'));
    await sleep(40);
    expect(server.requests.filter((request) => request.operation === 'TodosQuery')).toHaveLength(1);
    // A stream of connect(client) patches too, and refetches the types it names on each event.
    const stream = connect(client)
      .subscription(changed, 'todoChanged', {}, { refetch: ['Todo'] })
      [Symbol.asyncIterator]();
    const next = stream.next();
    // urql shares one stream between subscribers of the same subscription.
    await sleep(10);
    server.todos[2]!.done = true;
    transport.push({ id: 't3', done: true });
    expect(await next).toEqual({ done: false, value: { __typename: 'Todo', id: 't3', done: true } });
    await until(() => expect(server.requests.filter((request) => request.operation === 'TodosQuery')).toHaveLength(2));
    await until(() => expect(list()).toBe('t1:o t2:x t3:x t4:o t5:o'));
    await stream.return!();
  });

  // `insert` and `remove` of a subscription: each event's object goes into a list, or out of the
  // lists, as the server's, and nothing is asked.
  describe("a subscription's insert and remove", () => {
    const TODOS = { parent: null, key: 'todos', type: 'Todo' } as const;
    function Inserting({ at, into = TODOS }: { at?: 'start' | 'end'; into?: object }) {
      startSubscription()(changed, 'todoChanged', {}, undefined, { insert: { into, ...(at ? { at } : {}) } });
      return null;
    }
    let renders = 0;
    function Counted() {
      const data = startQuery(todosQuery, { limit: suite.run });
      renders++;
      return h('p', null, show(data.todos));
    }
    const ids = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, index) => `e${from + index}:o`).join(' ');

    for (const [label, exchange] of caches) {
      it(`puts each event's object into the list at insert.at, asks nothing, and 500 events share one overlay (${label})`, async () => {
        const server = createServer();
        const transport = events();
        renders = 0;
        const client = start(
          server.client(exchange(), transport.exchange),
          h(Counted, { key: 'todos' }),
          h(Inserting, { key: 'events', at: 'end' }),
        );
        await until(() => expect(text()).toBe(ALL));
        await until(() => expect(transport.sinks).toHaveLength(1));
        const asked = server.requests.length;
        const before = renders;
        const keyed = insertKeysComputed();
        const copied = insertItemsCopied();
        const looked = insertsLookedAt();
        for (let index = 0; index < 250; index++) transport.push({ id: `e${index}`, done: false });
        await until(() => expect(text()).toBe(`${ALL} ${ids(0, 250)}`));
        for (let index = 250; index < 500; index++) {
          transport.push({ id: `e${index}`, done: false });
          if (index % 50 === 49) await sleep(0);
        }
        await until(() => expect(text()).toBe(`${ALL} ${ids(0, 500)}`));
        // An insert looks its object up in the keys of the list, computed once a list: what that costs
        // grows with the events (the server's rows, keyed again as the overlay applies), not with the
        // rows the events put in (a scan of the list per insert computed 43 million keys here).
        expect(insertKeysComputed() - keyed).toBeLessThan(500 * 4 * 5);
        // Each application of the overlay makes the list once, after its inserts (it was a copy of the
        // list for each insert: 43 million items copied here).
        expect(insertItemsCopied() - copied).toBeLessThan(2 * 500 * 505);
        // An object of the data looks at the inserts into its own lists, not at every insert (each row
        // looked at each event's: 85 million looks here).
        expect(insertsLookedAt() - looked).toBeLessThan(2 * 500 * 500);
        expect(overlayCount(client)).toBe(1);
        // A render per burst of events, not per event.
        expect(renders - before).toBeLessThanOrEqual(12);
        // An event of a row the list shows patches it, where it is.
        transport.push({ id: 'e3', done: true });
        await until(() => expect(text()).toContain(' e2:o e3:x e4:o '));
        await sleep(40);
        expect(server.requests.length).toBe(asked);
        expect(
          text()
            .split(' ')
            .filter((shown) => shown.startsWith('e3:')),
        ).toHaveLength(1);
      });
    }

    it("puts the events of connect(client).subscription into the list, or out of it, as a component's, and asks nothing", async () => {
      const server = createServer();
      const transport = events();
      const client = start(server.client(cacheExchange, transport.exchange), h(Todos, { key: 'todos' }));
      await until(() => expect(text()).toBe(ALL));
      const asked = server.requests.length;
      // `into` as the compiler writes it: where the runtime finds the list.
      const stream = connect(client)
        .subscription(changed, 'todoChanged', {}, { insert: { into: TODOS as never, at: 'end' } })
        [Symbol.asyncIterator]();
      const next = stream.next();
      await until(() => expect(transport.sinks).toHaveLength(1));
      transport.push({ id: 'e1', done: false });
      expect(await next).toEqual({ done: false, value: { __typename: 'Todo', id: 'e1', done: false } });
      for (let index = 2; index <= 20; index++) transport.push({ id: `e${index}`, done: false });
      await until(() =>
        expect(text()).toBe(`${ALL} ${Array.from({ length: 20 }, (_, index) => `e${index + 1}:o`).join(' ')}`),
      );
      // The loop's events into the list are one entry of the optimistic store.
      expect(overlayCount(client)).toBe(1);
      await stream.return!();
      const removing = connect(client)
        .subscription(changed, 'todoChanged', {}, { remove: true })
        [Symbol.asyncIterator]();
      const removed = removing.next();
      await until(() => expect(transport.sinks).toHaveLength(1));
      transport.push({ id: 't2', done: false });
      await removed;
      await until(() => expect(text()).not.toContain('t2:'));
      await sleep(40);
      expect(server.requests.length).toBe(asked);
      await removing.return!();
    });

    it('puts an event at the start where insert.at is left out, and keeps it until the list is next asked', async () => {
      const server = createServer();
      const transport = events();
      const client = start(
        server.client(cacheExchange, transport.exchange),
        h(Todos, { key: 'todos' }),
        h(Inserting, { key: 'events' }),
        h(Mutator, { key: 'mutator' }),
      );
      await until(() => expect(text()).toBe(ALL));
      await until(() => expect(transport.sinks).toHaveLength(1));
      transport.push({ id: 'e1', done: false });
      await until(() => expect(text()).toBe(`e1:o ${ALL}`));
      // The list asked again for another reason: the server's list, which has no e1, shows.
      await seen.mutate(setDone, 'setDone', { id: 't2', done: true });
      await until(() => expect(plain(client)).toBe(true), 1000);
      expect(text()).toBe('t1:o t2:x t3:o t4:o t5:o');
    });

    it('shows the row of a mutation of this page once when its event comes too, before or after the result', async () => {
      const server = createServer();
      const transport = events();
      const answer = gate();
      server.hold = (request) =>
        request.operation === 'AddMutation' && request.variables.text === 'held' ? answer.promise : undefined;
      start(
        server.client(cacheExchange, transport.exchange),
        h(Todos, { key: 'todos' }),
        h(Inserting, { key: 'events', at: 'end' }),
        h(Mutator, { key: 'mutator' }),
      );
      await until(() => expect(text()).toBe(ALL));
      await until(() => expect(transport.sinks).toHaveLength(1));
      const add = (text: string) =>
        seen.mutate(
          addTodo,
          'addTodo',
          { text },
          {
            insert: { into: TODOS, value: { __typename: 'Todo', id: temporaryId(), done: false }, at: 'end' },
            refetch: false,
          },
        );
      // After the result: the event's row is the one the list shows.
      await add('first');
      await until(() => expect(text()).toBe(`${ALL} t6:o`));
      transport.push({ id: 't6', done: false });
      await sleep(30);
      expect(text()).toBe(`${ALL} t6:o`);
      // Before the result: the event's row and the value both show until the result says they are one.
      const held = add('held');
      await until(() => expect(server.todos.map((todo) => todo.id)).toContain('t7'));
      transport.push({ id: 't7', done: false });
      await until(() => expect(text()).toMatch(new RegExp(`^${ALL} t6:o \\S+:o t7:o$`)));
      answer.release();
      await held;
      await until(() => expect(text()).toBe(`${ALL} t6:o t7:o`));
      expect(seen.texts.filter((shown) => shown.split(' ').filter((each) => each === 't6:o').length > 1)).toEqual([]);
    });

    it('leaves the end of a list bounded by first alone where it shows all of it, and says so once in development', async () => {
      const server = createServer();
      const transport = events();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      // start() moves run on: the limit the screen reads, the event's too.
      const limit = suite.run + 1;
      start(
        server.client(cacheExchange, transport.exchange),
        h(Bounded, { key: 'todos', limit }),
        h(Inserting, { key: 'events', at: 'end', into: { ...TODOS, args: { first: 5, limit } } }),
      );
      await until(() => expect(text()).toBe(ALL));
      await until(() => expect(transport.sinks).toHaveLength(1));
      const asked = server.requests.length;
      transport.push({ id: 'e1', done: false });
      transport.push({ id: 'e2', done: false });
      await sleep(30);
      expect(text()).toBe(ALL);
      expect(server.requests.length).toBe(asked);
      expect(warn.mock.calls.filter((call) => String(call[0]).includes('bounded by first: 5'))).toHaveLength(1);
    });

    it("takes the event's object out of every list with remove: true, and the object whose ID the event is with a typename", async () => {
      const server = createServer();
      const deleted: OperationArtifact = {
        kind: 'subscription',
        name: 'DeletedSubscription',
        id: 'DeletedSubscription',
        document: 'subscription DeletedSubscription { todoDeleted }',
        entities: { Todo: { keys: ['id'], fields: [] } },
      };
      function Removing() {
        startSubscription()(changed, 'todoChanged', {}, undefined, { remove: true });
        startSubscription()(deleted, 'todoDeleted', {}, undefined, { remove: 'Todo' });
        return null;
      }
      // Each stream by its field.
      const streams = new Map<string, { next(value: unknown): void }>();
      const transport = subscriptionExchange({
        forwardSubscription: (request) => ({
          subscribe(sink: { next(value: unknown): void }) {
            const field = String(request.query).includes('todoDeleted') ? 'todoDeleted' : 'todoChanged';
            streams.set(field, sink);
            return { unsubscribe: () => void streams.delete(field) };
          },
        }),
      });
      start(
        server.client(cacheExchange, transport),
        h(Todos, { key: 'todos' }),
        h(First, { key: 'first' }),
        h(Removing, { key: 'events' }),
      );
      await until(() => expect(text()).toBe(`${ALL}first t1:o t2:o`));
      await until(() => expect(streams.size).toBe(2));
      const asked = server.requests.length;
      streams.get('todoChanged')!.next({ data: { todoChanged: { __typename: 'Todo', id: 't2', done: false } } });
      await until(() => expect(text()).toBe('t1:o t3:o t4:o t5:ofirst t1:o t3:o'));
      streams.get('todoDeleted')!.next({ data: { todoDeleted: 't3' } });
      await until(() => expect(text()).toBe('t1:o t4:o t5:ofirst t1:o t4:o'));
      await sleep(30);
      expect(server.requests.length).toBe(asked);
    });
  });

  // A stream's options are those of the render that opened it (and of the commits that show
  // it): an event of the previous variables' stream, arriving before its cleanup, does not
  // use the `refetch` option the new variables' render gave.
  for (const [label, exchange] of caches) {
    it(`an event of the previous variables' stream does not refetch with the new variables' option (${label})`, async () => {
      const server = createServer();
      const rooms = new Map<string, { next(value: unknown): void }>();
      const transport = subscriptionExchange({
        forwardSubscription: ({ variables }) => ({
          subscribe(sink: { next(value: unknown): void }) {
            rooms.set(String((variables as { room?: string })?.room), sink);
            return { unsubscribe: () => void rooms.delete(String((variables as { room?: string })?.room)) };
          },
        }),
      });
      const roomChanged: OperationArtifact = {
        ...changed,
        name: 'RoomChanged',
        id: 'RoomChanged',
        document: 'subscription RoomChanged($room: String!) { todoChanged(room: $room) { __typename id done } }',
      };
      function Room({ room }: { room: string }) {
        const event = startSubscription()(
          roomChanged,
          'todoChanged',
          { room },
          undefined,
          room === 'second' ? { refetch: ['Todo'] } : {},
        ) as Todo | undefined;
        return h('p', null, `event ${event ? show([event]) : '-'}`);
      }
      const client = server.client(exchange(), transport);
      const todos = () => server.requests.filter((request) => request.operation === 'TodosQuery').length;
      start(client, h(Todos, { key: 'todos' }), h(Room, { key: 'room', room: 'first' }));
      await until(() => expect(text()).toBe(`${ALL}event -`));
      await until(() => expect(rooms.has('first')).toBe(true));
      const first = rooms.get('first')!;
      expect(todos()).toBe(1);
      view.render(app(client, [h(Todos, { key: 'todos' }), h(Room, { key: 'room', room: 'second' })]));
      // Before the first room's stream is cleaned up (Preact: after paint).
      first.next({ data: { todoChanged: { __typename: 'Todo', id: 't9', done: true } } });
      await until(() => expect(rooms.has('second')).toBe(true));
      await sleep(30);
      expect(todos()).toBe(1);
      expect(text()).toBe(`${ALL}event -`);
      // The second room's event uses its option.
      rooms.get('second')!.next({ data: { todoChanged: { __typename: 'Todo', id: 't9', done: true } } });
      await until(() => expect(todos()).toBe(2));
    });
  }
}
