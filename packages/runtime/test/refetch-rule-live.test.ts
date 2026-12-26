/**
 * What is asked again after a mutation, for queries no component shows: `api.live()` (a
 * query as signals) and `api.watch()` come under the same rule as a mounted query (see
 * `refetch-rule.ts`): patched in full, not asked (in the mutation's `skipped`); otherwise asked,
 * with the rule's words in `cause.rule`. With Graphcache nothing changes. A component and a
 * signal reading one request are in the shared suite (`refetch-rule.ts`).
 */
import { effect } from '@preact/signals-core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import type { Client } from '@urql/core';
import { describe, expect, it } from 'vitest';
import { mutationExecutor, type CompiledDefinition } from '../src/client.ts';
import type { OperationArtifact } from '../src/index.ts';
import { connect } from '../src/signals.ts';
import { requestLog, type RequestLog } from '../src/testing.ts';
import { helpdeskServer, noteQuery, setStatus, ticketQuery, ticketsQuery } from './helpdesk.ts';
import { until } from './scenarios.ts';

interface Shown {
  id: string;
  status: string;
  internalNote?: string;
}

/** `defineQuery((query, id: string) => query.ticket({ id }))`, over one of the help desk's ticket queries. */
const byId = (artifact: OperationArtifact): CompiledDefinition => ({
  artifact,
  arity: 1,
  variables: (id) => [{ id }, id],
  read: (data) => (data as { ticket: Shown }).ticket,
});
const tickets: CompiledDefinition = {
  artifact: ticketsQuery,
  arity: 0,
  variables: () => [{}, undefined],
  read: (data) => (data as { tickets: Shown[] }).tickets,
};

/** A reader of one definition without a component: what it shows now, and how to stop it. */
interface Reader {
  value(): unknown;
  stop(): void;
}
const readers: Record<string, (client: Client, definition: CompiledDefinition, arg?: unknown) => Reader> = {
  'api.live()': (client, definition, arg) => {
    const live = connect(client).live(definition, ...(definition.arity ? [arg] : []));
    const stop = effect(() => void live.data.value);
    return { value: () => live.data.peek(), stop: () => (stop(), live.dispose()) };
  },
  'api.watch()': (client, definition, arg) => {
    let data: unknown;
    const stop = connect(client).watch(
      definition,
      ...(definition.arity ? [arg] : []),
      (state: { data: unknown }) => void (data = state.data),
    ) as () => void;
    return { value: () => data, stop };
  },
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
const describeTicket = (ticket: unknown) => {
  const { id, status } = ticket as Shown;
  return `${id} ${status}`;
};
const mutationOf = (log: RequestLog) => log.find((entry) => entry.kind === 'mutation')!;
const queried = (log: RequestLog) => log.filter((entry) => entry.kind === 'query' && entry.reason === 'mutation');

describe.each(Object.keys(readers))('what %s asks again after a mutation', (name) => {
  const read = readers[name]!;

  it('patched in full: not asked, shows the new values, and the mutation says it left it alone', async () => {
    const server = helpdeskServer();
    const client = server.client();
    const reader = read(client, byId(ticketQuery), 't1');
    await until(() => expect(reader.value() && describeTicket(reader.value())).toBe('t1 OPEN'));
    const log = requestLog(client);
    await mutationExecutor(client)(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
    await until(() => expect(describeTicket(reader.value())).toBe('t1 CLOSED'));
    await settle();
    expect(server.after('TicketQuery')).toEqual([]);
    expect(mutationOf(log).skipped).toEqual([{ operation: 'TicketQuery', variables: { id: 't1' }, rule: 'patched' }]);
    reader.stop();
    log.stop();
  });

  it('reads a field the result does not carry: asked, and says which', async () => {
    const server = helpdeskServer();
    const client = server.client();
    const reader = read(client, byId(noteQuery), 't1');
    await until(() => expect(reader.value() && describeTicket(reader.value())).toBe('t1 OPEN'));
    const log = requestLog(client);
    server.tickets.find((ticket) => ticket.id === 't1')!.internalNote = 'call back';
    await mutationExecutor(client)(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
    await until(() => expect((reader.value() as Shown).internalNote).toBe('call back'));
    expect(server.after('NoteQuery')).toHaveLength(1);
    expect(queried(log).map((entry) => entry.cause?.rule)).toEqual(['reads Ticket.internalNote']);
    expect(mutationOf(log).skipped).toBeUndefined();
    reader.stop();
    log.stop();
  });

  it('a list of the type: asked', async () => {
    const server = helpdeskServer();
    const client = server.client();
    const reader = read(client, tickets);
    await until(() =>
      expect((reader.value() as Shown[] | undefined)?.map(describeTicket).join(', ')).toBe('t1 OPEN, t2 OPEN'),
    );
    const log = requestLog(client);
    await mutationExecutor(client)(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
    await until(() => expect(server.after('TicketsQuery')).toHaveLength(1));
    await until(() => expect((reader.value() as Shown[]).map(describeTicket).join(', ')).toBe('t1 CLOSED, t2 OPEN'));
    expect(queried(log).map((entry) => entry.cause?.rule)).toEqual(['list of Ticket']);
    reader.stop();
    log.stop();
  });

  it('changes nothing with Graphcache: nothing asked by type, a list neither', async () => {
    const server = helpdeskServer();
    const client = server.client(graphcache());
    const readers = [read(client, byId(ticketQuery), 't1'), read(client, tickets)];
    await until(() => expect(readers.every((reader) => reader.value() !== undefined)).toBe(true));
    const log = requestLog(client);
    await mutationExecutor(client)(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
    await until(() => expect(describeTicket(readers[0]!.value())).toBe('t1 CLOSED'));
    await settle();
    expect(log.filter((entry) => entry.outcome === 'network').map((entry) => entry.operation)).toEqual(['setStatus']);
    expect(mutationOf(log).skipped).toBeUndefined();
    for (const reader of readers) reader.stop();
    log.stop();
  });
});
