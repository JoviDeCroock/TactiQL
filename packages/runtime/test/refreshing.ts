/**
 * `isRefreshing(query)`: true from the moment a request asking the network again for the
 * arguments on screen goes out until its answer (or its error) is in, whatever asked it but a
 * poll: a mutation's result (by type, or by the refetch rule), `refetch()`, a mount with
 * `cache-and-network` that shows what the cache has. Never on a first load, never for a query
 * the rule left alone (nothing is asked), and not for data of earlier arguments
 * (`keepPrevious`), which is `isStale`'s. The same under urql's document cache and Graphcache,
 * as the request log says. The scenarios run in React (`react-refreshing.test.ts`); Preact
 * (`preact-refreshing.test.ts`) runs those where its binding is what is tested (see `ledger`; the other cases of a table run in React).
 */
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { cacheExchange, type Client } from '@urql/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { painted } from './preact-frames.ts';
import { afterCacheExchange, type OperationArtifact } from '../src/index.ts';
import { requestLog, type RequestLog } from '../src/testing.ts';
import { helpdeskServer, noteQuery, setStatus, ticketQuery, ticketQueryUnlisted } from './helpdesk.ts';
import { gate, watchdog } from './optimistic.ts';
import type { Bindings, View } from './scenarios.ts';
import { until } from './scenarios.ts';

type Mutate = (artifact: OperationArtifact, field: string, variables: object, options?: object) => Promise<unknown>;
interface Shown {
  id: string;
  subject?: string;
  status?: string;
  internalNote?: string | null;
  assignee?: { name: string } | null;
}

/** These scenarios never reset an error boundary: a view without `reset` runs them. */
export function refreshingScenarios(view: Omit<View, 'reset'>, bindings: Bindings): void {
  const { h, Suspense, Boundary } = view;
  const startQuery = bindings.startQuery as (
    artifact: OperationArtifact,
    variables?: object,
    options?: object,
  ) => Record<string, unknown>;
  const startMutation = bindings.startMutation as () => Mutate;
  const isStale = bindings.isStale as (target: unknown) => boolean;
  const isRefreshing = bindings.isRefreshing as (target: unknown) => boolean;

  const app = (client: Client, children: unknown[]) =>
    h(
      bindings.Provider,
      { value: client },
      h(Boundary, null, h(Suspense, { fallback: h('p', null, 'Loading') }, ...children)),
    );

  const seen = { mutate: undefined as unknown as Mutate, queries: new Map<string, unknown>() };
  /** What `isRefreshing` and `isStale` said at each render that showed data, by label. */
  const renders: { label: string; refreshing: boolean; stale: boolean }[] = [];
  // @urql/preact keeps suspended queries by request key across clients: every test has its own run.
  let run = 9000;

  const describeTicket = (ticket: Shown | null | undefined) => {
    if (!ticket) return '-';
    const parts = [ticket.id];
    if ('subject' in ticket) parts.push(ticket.subject!);
    if ('status' in ticket) parts.push(ticket.status!);
    if ('assignee' in ticket) parts.push(ticket.assignee?.name ?? 'nobody');
    if ('internalNote' in ticket) parts.push(`note ${ticket.internalNote}`);
    return parts.join(' ');
  };
  /** One ticket by id, with the query and options given; `[refreshing]` and `[stale]` as the helpers say. */
  function Ticket({
    artifact,
    id,
    label,
    options,
  }: {
    artifact: OperationArtifact;
    id: string;
    label: string;
    options?: object;
  }) {
    const query = startQuery(artifact, { id, run }, options);
    seen.queries.set(label, query);
    const refreshing = isRefreshing(query);
    const stale = isStale(query);
    renders.push({ label, refreshing, stale });
    return h(
      'p',
      null,
      `${label}: ${describeTicket(query.ticket as Shown)}${stale ? ' [stale]' : ''}${refreshing ? ' [refreshing]' : ''};`,
    );
  }
  function Mutator() {
    seen.mutate = startMutation();
    return null;
  }

  let dog: ReturnType<typeof watchdog> | undefined;
  beforeEach(() => {
    dog = watchdog();
    renders.length = 0;
  });
  afterEach(() => {
    view.unmount();
    dog?.restore();
    vi.restoreAllMocks();
    expect(dog?.tripped, 'the event loop was starved by microtasks queued without end').toBe(false);
  });

  const start = (client: Client, ...children: unknown[]) => {
    run++;
    seen.queries.clear();
    view.render(app(client, [...children, h(Mutator, { key: 'mutator' })]));
    return requestLog(client);
  };
  const text = () => view.text();
  /** The screen shows this, and the hooks' effects ran (Preact runs a mount's effects after its frame). */
  const shown = async (expected: string) => {
    await until(() => expect(text()).toBe(expected));
    await painted();
  };
  /** The query requests the network was sent for the operation, as the request log says. */
  const asked = (log: RequestLog, operation: string) =>
    log.filter((entry) => entry.kind === 'query' && entry.operation === operation && entry.outcome !== 'cache');
  const caches = [
    ['the document cache', () => [cacheExchange, afterCacheExchange()]],
    ['Graphcache', () => [graphcache(), afterCacheExchange()]],
  ] as const;
  /** And a client without a cache, whose call sites hold what their request brought (no urql hook hands out anything new). */
  const clients = [...caches, ['a client without a cache', () => []]] as const;
  // Which request counts as a refresh, by cache and client, is the ledger's (reasons.ts): the same
  // code under React's binding and Preact's. Those cases run once, with React. Preact runs what
  // its binding does: a first load, a render as a refresh starts and ends (refetch(), a poll, a
  // cache-and-network mount), keepPrevious and a failure, under the document cache.
  const ledger = view.react ? it : (Object.assign(() => {}, { each: () => () => {} }) as unknown as typeof it);

  it('is false for data on screen with nothing asked, and true for neither while a first load suspends', async () => {
    const server = helpdeskServer();
    const held = gate();
    server.hold = (request) => (request.operation === 'TicketQuery' ? held.promise : undefined);
    start(server.client(), h(Ticket, { key: 'a', artifact: ticketQuery, id: 't1', label: 'ticket' }));
    await until(() => expect(text()).toBe('Loading'));
    held.release();
    await shown('ticket: t1 Printer OPEN Ada;');
    expect(renders.filter((render) => render.refreshing || render.stale)).toEqual([]);
  });

  ledger(
    'is true while a mutation asks the query again by the types it can hold (the document cache), until the answer is in',
    async () => {
      const server = helpdeskServer();
      const log = start(
        server.client(),
        h(Ticket, { key: 'a', artifact: ticketQueryUnlisted, id: 't1', label: 'old' }),
      );
      await shown('old: t1 Printer OPEN Ada;');
      const held = gate();
      server.hold = (request) => (request.operation === 'UnlistedQuery' ? held.promise : undefined);
      log.clear();
      await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
      await until(() => expect(text()).toMatch(/^old: t1 Printer \w+ Ada \[refreshing\];$/));
      expect(asked(log, 'UnlistedQuery').map((entry) => entry.reason)).toEqual(['mutation']);
      held.release();
      await until(() => expect(text()).toBe('old: t1 Printer CLOSED Ada;'));
    },
  );

  ledger.each(caches)(
    'is true while a mutation asks a query again by the refetch rule (%s), until the answer is in',
    async (_name, exchanges) => {
      const server = helpdeskServer();
      const log = start(
        server.client(exchanges()),
        h(Ticket, { key: 'a', artifact: noteQuery, id: 't1', label: 'note' }),
      );
      await shown('note: t1 OPEN note vip;');
      const held = gate();
      server.hold = (request) => (request.operation === 'NoteQuery' ? held.promise : undefined);
      server.tickets[0]!.internalNote = 'closed by Ada';
      log.clear();
      await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
      await until(() => expect(text()).toMatch(/^note: t1 \w+ note vip \[refreshing\];$/));
      expect(asked(log, 'NoteQuery').map((entry) => [entry.reason, entry.cause?.rule])).toEqual([
        ['mutation', 'reads Ticket.internalNote'],
      ]);
      held.release();
      await until(() => expect(text()).toBe('note: t1 CLOSED note closed by Ada;'));
    },
  );

  ledger.each(caches)(
    'is never true for a query a mutation asks nothing of (%s): the patch shows the result',
    async (name, exchanges) => {
      const server = helpdeskServer();
      const log = start(
        server.client(exchanges()),
        h(Ticket, { key: 'a', artifact: ticketQuery, id: 't1', label: 'ticket' }),
      );
      await shown('ticket: t1 Printer OPEN Ada;');
      log.clear();
      await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
      await until(() => expect(text()).toBe('ticket: t1 Printer CLOSED Ada;'));
      // Long enough for a re-ask to go out and come back (the server answers in 5 ms).
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(asked(log, 'TicketQuery')).toEqual([]);
      if (name === 'the document cache')
        expect(log.find((entry) => entry.kind === 'mutation')!.skipped?.map((skip) => skip.rule)).toEqual(['patched']);
      expect(renders.filter((render) => render.refreshing)).toEqual([]);
    },
  );

  it.each(view.react ? clients : clients.slice(0, 1))(
    'is true while refetch() is on its way (%s), and false once its answer is in',
    async (_name, exchanges) => {
      const server = helpdeskServer();
      const log = start(
        server.client(exchanges()),
        h(Ticket, { key: 'a', artifact: ticketQuery, id: 't1', label: 'ticket' }),
      );
      await shown('ticket: t1 Printer OPEN Ada;');
      const held = gate();
      server.hold = (request) => (request.operation === 'TicketQuery' ? held.promise : undefined);
      server.tickets[0]!.subject = 'Printer jam';
      log.clear();
      const done = bindings.refetch(seen.queries.get('ticket'));
      await until(() => expect(text()).toBe('ticket: t1 Printer OPEN Ada [refreshing];'));
      expect(asked(log, 'TicketQuery').map((entry) => [entry.reason, entry.cause?.name])).toEqual([
        ['refetch', 'refetch'],
      ]);
      held.release();
      await done;
      await until(() => expect(text()).toBe('ticket: t1 Printer jam OPEN Ada;'));
    },
  );

  it.each(view.react ? caches : caches.slice(0, 1))(
    "is true while a mount with cache-and-network shows the cache's data and asks the network (%s)",
    async (_name, exchanges) => {
      const server = helpdeskServer();
      const client = server.client(exchanges());
      const options = { requestPolicy: 'cache-and-network' };
      const log = start(client, h(Ticket, { key: 'a', artifact: ticketQuery, id: 't1', label: 'ticket', options }));
      await shown('ticket: t1 Printer OPEN Ada;');
      // Another page, then back: the cache has the ticket, the network is asked for it again.
      view.render(app(client, [h('p', { key: 'other' }, 'other;')]));
      await shown('other;');
      const held = gate();
      server.hold = (request) => (request.operation === 'TicketQuery' ? held.promise : undefined);
      server.tickets[0]!.subject = 'Printer jam';
      log.clear();
      view.render(app(client, [h(Ticket, { key: 'b', artifact: ticketQuery, id: 't1', label: 'back', options })]));
      await until(() => expect(text()).toBe('back: t1 Printer OPEN Ada [refreshing];'));
      held.release();
      await until(() => expect(text()).toBe('back: t1 Printer jam OPEN Ada;'));
    },
  );

  it.each(view.react ? clients : clients.slice(0, 1))(
    'is never true for a poll (%s), though its request is on its way',
    async (_name, exchanges) => {
      const server = helpdeskServer();
      const log = start(
        server.client(exchanges()),
        h(Ticket, { key: 'a', artifact: ticketQuery, id: 't1', label: 'ticket', options: { pollInterval: 30 } }),
      );
      await shown('ticket: t1 Printer OPEN Ada;');
      const held = gate();
      server.hold = (request) => (request.operation === 'TicketQuery' ? held.promise : undefined);
      server.tickets[0]!.subject = 'Printer jam';
      const before = server.requests.length;
      log.clear();
      await until(() =>
        expect(server.requests.slice(before).map((request) => request.operation)).toContain('TicketQuery'),
      );
      // The poll is held: well past when a render would show it.
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(asked(log, 'TicketQuery').map((entry) => [entry.reason, entry.cause?.name])[0]).toEqual([
        'refetch',
        'poll',
      ]);
      held.release();
      await until(() => expect(text()).toBe('ticket: t1 Printer jam OPEN Ada;'));
      expect(renders.filter((render) => render.refreshing)).toEqual([]);
    },
  );

  it('is isStale, not isRefreshing, while keepPrevious shows the data of earlier arguments', async () => {
    const server = helpdeskServer();
    const client = server.client();
    const options = { keepPrevious: true };
    start(client, h(Ticket, { key: 'a', artifact: ticketQuery, id: 't1', label: 'ticket', options }));
    await shown('ticket: t1 Printer OPEN Ada;');
    const held = gate();
    server.hold = (request) => (request.operation === 'TicketQuery' ? held.promise : undefined);
    view.render(
      app(client, [
        h(Ticket, { key: 'a', artifact: ticketQuery, id: 't2', label: 'ticket', options }),
        h(Mutator, { key: 'mutator' }),
      ]),
    );
    await until(() => expect(text()).toBe('ticket: t1 Printer OPEN Ada [stale];'));
    held.release();
    await until(() => expect(text()).toBe('ticket: t2 Login OPEN Grace;'));
    expect(renders.filter((render) => render.refreshing)).toEqual([]);
  });

  it('goes false when the request asked again fails: the data stays, and refetch() rejects with the error', async () => {
    const server = helpdeskServer();
    start(server.client(), h(Ticket, { key: 'a', artifact: ticketQuery, id: 't1', label: 'ticket' }));
    await shown('ticket: t1 Printer OPEN Ada;');
    const held = gate();
    server.hold = (request) => (request.operation === 'TicketQuery' ? held.promise : undefined);
    server.fail = (request) => request.operation === 'TicketQuery';
    const done = bindings.refetch(seen.queries.get('ticket')).then(
      () => undefined,
      (error: Error) => error,
    );
    await until(() => expect(text()).toBe('ticket: t1 Printer OPEN Ada [refreshing];'));
    held.release();
    expect(String(await done)).toMatch(/The server is down/);
    await until(() => expect(text()).toBe('ticket: t1 Printer OPEN Ada;'));
  });
}
