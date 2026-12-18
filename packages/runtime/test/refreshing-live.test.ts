/**
 * `isRefreshing(current.data.value)` for a live query (`api.live()`): `loading` with its data
 * shown, as for a component (`refreshing.ts`; a live query does not poll). Read in an effect, it
 * is followed as a signal: the effect runs again when it changes.
 */
import { effect, signal } from '@preact/signals-core';
import { cacheExchange as graphcache } from '@urql/exchange-graphcache';
import { cacheExchange } from '@urql/core';
import { describe, expect, it } from 'vitest';
import { mutationExecutor, type CompiledDefinition } from '../src/client.ts';
import { afterCacheExchange, type OperationArtifact } from '../src/index.ts';
import { connect, isRefreshing, isStale, refetch } from '../src/signals.ts';
import { helpdeskServer, noteQuery, setStatus, ticketQuery } from './helpdesk.ts';
import { gate } from './optimistic.ts';
import { until } from './scenarios.ts';

interface Shown {
  id: string;
  subject?: string;
  status: string;
  internalNote?: string;
}

const byId = (artifact: OperationArtifact): CompiledDefinition => ({
  artifact,
  arity: 1,
  variables: (id) => [{ id }, id],
  read: (data) => (data as { ticket: Shown }).ticket,
});

/** A live query of a ticket, and what an effect saw each time it ran: the text, and `[refreshing]` while the helper says so. */
function watchTicket(client: Parameters<typeof connect>[0], artifact: OperationArtifact, id: string, options?: object) {
  const live = connect(client).live(byId(artifact), id, options as never);
  const seen: string[] = [];
  const stop = effect(() => {
    const ticket = live.data.value as Shown | undefined;
    if (!ticket) return;
    // Only the fields its query selects (the development guard throws on another).
    const subject = 'subject' in ticket ? ticket.subject : '';
    const note = 'internalNote' in ticket ? ticket.internalNote : '';
    seen.push(`${ticket.id} ${subject}${ticket.status} ${note}${isStale(ticket) ? '[stale]' : ''}${isRefreshing(ticket) ? '[refreshing]' : ''}`.replace(/ +/g, ' ').trim());
  });
  return { live, seen, last: () => seen.at(-1), stop: () => (stop(), live.dispose()) };
}

describe.each([
  ['the document cache', () => [cacheExchange, afterCacheExchange()]],
  ['Graphcache', () => [graphcache(), afterCacheExchange()]],
] as const)('isRefreshing of a live query (%s)', (_name, exchanges) => {
  it('is true while a mutation asks it again, and refetch() too, until the answer is in', async () => {
    const server = helpdeskServer();
    const client = server.client(exchanges());
    const reader = watchTicket(client, noteQuery, 't1');
    await until(() => expect(reader.last()).toBe('t1 OPEN vip'));
    const held = gate();
    server.hold = (request) => (request.operation === 'NoteQuery' ? held.promise : undefined);
    server.tickets[0]!.internalNote = 'closed';
    await mutationExecutor(client)(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
    await until(() => expect(reader.last()).toMatch(/^t1 \w+ vip\[refreshing\]$/));
    held.release();
    await until(() => expect(reader.last()).toBe('t1 CLOSED closed'));
    const again = gate();
    server.hold = (request) => (request.operation === 'NoteQuery' ? again.promise : undefined);
    const done = refetch(reader.live.data.value as object);
    await until(() => expect(reader.last()).toBe('t1 CLOSED closed[refreshing]'));
    again.release();
    await done;
    await until(() => expect(reader.last()).toBe('t1 CLOSED closed'));
    reader.stop();
  });

  it('is never true on the first load, nor while keepPrevious shows an earlier argument\'s data (isStale)', async () => {
    const server = helpdeskServer();
    const client = server.client(exchanges());
    const held = gate();
    server.hold = (request) => (request.operation === 'TicketQuery' ? held.promise : undefined);
    const id = signal('t1');
    const reader = watchTicket(client, ticketQuery, id as never, { keepPrevious: true });
    await new Promise((resolve) => setTimeout(resolve, 30));
    held.release();
    await until(() => expect(reader.last()).toBe('t1 PrinterOPEN'));
    const again = gate();
    server.hold = (request) => (request.operation === 'TicketQuery' ? again.promise : undefined);
    id.value = 't2';
    await until(() => expect(reader.last()).toBe('t1 PrinterOPEN [stale]'));
    again.release();
    await until(() => expect(reader.last()).toBe('t2 LoginOPEN'));
    expect(reader.seen.filter((line) => line.includes('[refreshing]'))).toEqual([]);
    reader.stop();
  });
});
