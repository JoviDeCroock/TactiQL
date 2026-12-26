/**
 * What is asked again after a mutation with urql's document cache: a mounted query the
 * result patched in full is left alone, the others are asked as before, and the request log
 * says which and why (`cause.rule`, the mutation entry's `skipped`). The same scenarios run in
 * React and Preact (`react-refetch-rule.test.ts`, `preact-refetch-rule.test.ts`).
 */
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { cacheExchange, type Client, type Exchange } from '@urql/core';
import { effect } from '@preact/signals-core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { painted } from './preact-frames.ts';
import { afterCacheExchange, temporaryId, type OperationArtifact } from '../src/index.ts';
import { lineOf, requestLog, type RequestLog } from '../src/testing.ts';
import {
  addComment,
  addCommentLinked,
  addCommentToTicket,
  commentsQuery,
  deleteTicket,
  assign,
  assignedQuery,
  assigneeContactQuery,
  assignWithContact,
  assignWithManager,
  contactQuery,
  managerQuery,
  openTicketQuery,
  assignNamed,
  closeAll,
  helpdeskServer,
  markRead,
  noteQuery,
  setStatus,
  setStatusOptimistic,
  setStatusPayload,
  switchContact,
  switchContactOptimistic,
  ticketQuery,
  ticketQueryUnlisted,
  ticketsQuery,
  timelineQuery,
  touch,
  viewerQuery,
} from './helpdesk.ts';
import { connect } from '../src/signals.ts';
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
  customer?: { name: string };
  timeline_1a2b3c4d?: { text: string }[];
}

/** These scenarios never reset an error boundary: a view without `reset` runs them. */
export function refetchRuleScenarios(view: Omit<View, 'reset'>, bindings: Bindings): void {
  const { h, Suspense, Boundary } = view;
  const startQuery = bindings.startQuery as (
    artifact: OperationArtifact,
    variables?: object,
  ) => Record<string, unknown>;
  const startMutation = bindings.startMutation as () => Mutate;

  const app = (client: Client, children: unknown[]) =>
    h(
      bindings.Provider,
      { value: client },
      h(Boundary, null, h(Suspense, { fallback: h('p', null, 'Loading') }, ...children)),
    );

  const seen = { mutate: undefined as unknown as Mutate, queries: new Map<string, unknown>() };
  // @urql/preact keeps suspended queries by request key across clients: every test has its own run.
  let run = 5000;

  /** What a ticket shows of the fields its query selects (the development guard throws on any other). */
  const describeTicket = (ticket: Shown | null | undefined) => {
    if (!ticket) return '-';
    const parts = [ticket.id];
    if ('subject' in ticket) parts.push(ticket.subject!);
    if ('status' in ticket) parts.push(ticket.status!);
    if ('assignee' in ticket) parts.push(ticket.assignee?.name ?? 'nobody');
    if ('internalNote' in ticket) parts.push(`note ${ticket.internalNote}`);
    if ('timeline_1a2b3c4d' in ticket) parts.push(ticket.timeline_1a2b3c4d!.map((event) => event.text).join('/'));
    return parts.join(' ');
  };
  /** One ticket by id, with the query given. */
  function Ticket({ artifact, id, label }: { artifact: OperationArtifact; id: string; label: string }) {
    const query = startQuery(artifact, { id, run });
    seen.queries.set(label, query);
    return h('p', null, `${label}: ${describeTicket(query.ticket as Shown)};`);
  }
  type Contact =
    | { __typename: 'Person'; name: string }
    | { __typename: 'Company'; name: string; domain: string }
    | null;
  /** A contact as its query selects it: a company's domain only on a company (the development guard throws on a field not selected). */
  const describeContact = (contact: Contact) =>
    !contact ? 'none' : contact.__typename === 'Company' ? `${contact.name} ${contact.domain}` : contact.name;
  /** A ticket's contact (`contactQuery`), or its assignee's (`assigneeContactQuery`). */
  function ContactOf({ artifact, id }: { artifact: OperationArtifact; id: string }) {
    const ticket = startQuery(artifact, { id, run }).ticket as {
      contact?: Contact;
      assignee?: { name: string; contact: Contact };
    };
    if ('assignee' in ticket)
      return h('p', null, `assignee: ${ticket.assignee!.name} ${describeContact(ticket.assignee!.contact)};`);
    return h('p', null, `contact: ${describeContact(ticket.contact!)};`);
  }
  function Open() {
    const ticket = startQuery(openTicketQuery, { id: 't1', run }).openTicket as Shown | null;
    return h('p', null, `open: ${ticket ? describeTicket(ticket) : 'not found'};`);
  }
  function Managed() {
    const ticket = startQuery(managerQuery, { id: 't1', run }).ticket as {
      assignee: { name: string; manager: { name: string } | null };
    };
    return h('p', null, `managed: ${ticket.assignee.name} / ${ticket.assignee.manager?.name ?? '-'};`);
  }
  function Tickets() {
    const tickets = startQuery(ticketsQuery, { run }).tickets as Shown[];
    return h('p', null, `list: ${tickets.map(describeTicket).join(', ')};`);
  }
  function Assigned() {
    const viewer = startQuery(assignedQuery, { run }).viewer as { name: string; assignedTicket: Shown | null };
    return h('p', null, `assigned: ${viewer.name} ${describeTicket(viewer.assignedTicket)};`);
  }
  /** A ticket's comments: `insert.into` names the list as the read `ticket.comments` gives it. */
  function Comments({ id }: { id: string }) {
    const ticket = startQuery(commentsQuery, { id, run }).ticket as {
      id: string;
      status: string;
      comments: { text: string }[];
    } | null;
    seen.queries.set(`comments ${id}`, ticket);
    return h(
      'p',
      null,
      `comments: ${ticket ? `${ticket.id} ${ticket.status} ${ticket.comments.map((comment) => comment.text).join('/')}` : '-'};`,
    );
  }
  function Viewer() {
    const viewer = startQuery(viewerQuery, { run }).viewer as { name: string };
    return h('p', null, `viewer: ${viewer.name};`);
  }
  function Mutator() {
    seen.mutate = startMutation();
    return null;
  }

  let dog: ReturnType<typeof watchdog> | undefined;
  beforeEach(() => {
    dog = watchdog();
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
  /** The requests that went to the network, as log lines. */
  const sent = (log: RequestLog) => log.filter((entry) => entry.outcome === 'network').map(lineOf);
  /**
   * A pause that shows nothing more follows what a mutation's result caused. It is no wait for a
   * request: on a busy machine one goes out later than it waits, so a request the test expects is
   * waited for first (`until` on the log), and this pause only shows that no other follows.
   */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
  /**
   * The screen shows this, and the hooks' effects ran: Preact runs a mount's effects (urql's
   * subscription among them) after the next frame, or at the next render, as a user's click
   * comes after them.
   */
  const shown = async (expected: string) => {
    await until(() => expect(text()).toBe(expected));
    // Preact runs a mount's effects after its frame.
    await painted();
  };
  const mutationOf = (log: RequestLog) => log.find((entry) => entry.kind === 'mutation')!;
  /** The query the mutation asked again. */
  const queried = (log: RequestLog) => log.find((entry) => entry.kind === 'query' && entry.reason === 'mutation');

  it('leaves a query the result patched in full alone: it shows the new values at once', async () => {
    const server = helpdeskServer();
    const log = start(server.client(), h(Ticket, { key: 'a', artifact: ticketQuery, id: 't1', label: 'ticket' }));
    await shown('ticket: t1 Printer OPEN Ada;');
    log.clear();
    await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
    await until(() => expect(text()).toBe('ticket: t1 Printer CLOSED Ada;'), 150);
    await settle();
    expect(server.after('TicketQuery')).toEqual([]);
    expect(sent(log)).toEqual(['mutation setStatus (call)']);
    expect(mutationOf(log).skipped).toEqual([
      { operation: 'TicketQuery', variables: { id: 't1', run }, rule: 'patched' },
    ]);
    expect(text()).toBe('ticket: t1 Printer CLOSED Ada;');
  });

  it('leaves a query on another object of the type alone, and unchanged', async () => {
    const server = helpdeskServer();
    const log = start(server.client(), h(Ticket, { key: 'a', artifact: ticketQuery, id: 't2', label: 'other' }));
    await shown('other: t2 Login OPEN Grace;');
    log.clear();
    await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
    await settle();
    expect(server.after('TicketQuery')).toEqual([]);
    expect(mutationOf(log).skipped).toEqual([
      { operation: 'TicketQuery', variables: { id: 't2', run }, rule: 'holds none of its objects' },
    ]);
    expect(text()).toBe('other: t2 Login OPEN Grace;');
  });

  it('asks again a query that reads a field of the object the result does not carry, and says which', async () => {
    const server = helpdeskServer();
    const log = start(server.client(), h(Ticket, { key: 'a', artifact: noteQuery, id: 't1', label: 'note' }));
    await shown('note: t1 OPEN note vip;');
    log.clear();
    server.tickets[0]!.internalNote = 'closed by Ada';
    await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
    await until(() => expect(text()).toBe('note: t1 CLOSED note closed by Ada;'));
    expect(sent(log)).toEqual([
      'mutation setStatus (call)',
      `query NoteQuery (mutation: setStatus) after ${mutationOf(log).id}`,
    ]);
    expect(queried(log)!.cause).toEqual({ name: 'setStatus', types: ['Ticket'], rule: 'reads Ticket.internalNote' });
    expect(mutationOf(log).skipped).toBeUndefined();
  });

  it('asks again a query that reads a field with arguments of the object', async () => {
    const server = helpdeskServer();
    const log = start(server.client(), h(Ticket, { key: 'a', artifact: timelineQuery, id: 't1', label: 'timeline' }));
    await shown('timeline: t1 opened;');
    log.clear();
    await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
    await until(() => expect(text()).toBe('timeline: t1 opened/status CLOSED;'));
    expect(sent(log)).toEqual([
      'mutation setStatus (call)',
      `query TimelineQuery (mutation: setStatus) after ${mutationOf(log).id}`,
    ]);
    expect(queried(log)!.cause?.rule).toBe('reads Ticket.timeline(first:)');
  });

  it.each(['setStatus', 'setStatusPayload'])(
    'refreshes a field with arguments when %s returns only the key of the displayed object',
    async (field) => {
      const server = helpdeskServer();
      const log = start(
        server.client(),
        h(Ticket, { key: 'a', artifact: timelineQuery, id: 't1', label: 'timeline' }),
        h(Ticket, { key: 'b', artifact: timelineQuery, id: 't2', label: 'other' }),
      );
      await shown('timeline: t1 opened;other: t2 opened;');
      log.clear();
      const selection = field === 'setStatus' ? '__typename id' : '__typename ticket { __typename id }';
      await seen.mutate(
        {
          kind: 'mutation',
          name: 'SetStatusKey',
          id: 'SetStatusKey',
          document: `mutation SetStatusKey($id: ID!, $status: String!) { ${field}(id: $id, status: $status) { ${selection} } }`,
          typenames: field === 'setStatus' ? ['Ticket'] : ['StatusPayload', 'Ticket'],
          entities: { Ticket: { keys: ['id'], fields: [] } },
        },
        field,
        { id: 't1', status: 'CLOSED' },
      );
      await until(() => expect(text()).toBe('timeline: t1 opened/status CLOSED;other: t2 opened;'));
      expect(server.after('TimelineQuery').map((request) => request.variables.id)).toEqual(['t1']);
      expect(queried(log)!.cause?.rule).toBe('reads Ticket.timeline(first:)');
    },
  );

  it('asks again a list of the type, and a link to it from an object nothing anchors', async () => {
    const server = helpdeskServer();
    const log = start(server.client(), h(Tickets, { key: 'list' }), h(Assigned, { key: 'assigned' }));
    await shown('list: t1 Printer OPEN, t2 Login OPEN;assigned: Ada t1 Printer OPEN;');
    log.clear();
    // The server moves the viewer's ticket: the result cannot say so.
    server.assigned = 't2';
    await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
    await until(() => expect(text()).toBe('list: t1 Printer CLOSED, t2 Login OPEN;assigned: Ada t2 Login OPEN;'));
    const rules = Object.fromEntries(
      log.filter((entry) => entry.kind === 'query').map((entry) => [entry.operation, entry.cause?.rule]),
    );
    expect(rules).toEqual({ TicketsQuery: 'list of Ticket', AssignedQuery: 'link to Ticket' });
  });

  it('asks again where the result moves a link to an object it carries only the key of, and patches it when it carries what is read', async () => {
    const server = helpdeskServer();
    const log = start(server.client(), h(Ticket, { key: 'a', artifact: ticketQuery, id: 't1', label: 'ticket' }));
    await shown('ticket: t1 Printer OPEN Ada;');
    log.clear();
    // `assignee { id }`: the query shows the assignee's name, the result has only Grace's id.
    await seen.mutate(assign, 'assign', { id: 't1', member: 'm2' });
    await until(() => expect(text()).toBe('ticket: t1 Printer OPEN Grace;'));
    expect(sent(log).slice(1)).toEqual([`query TicketQuery (mutation: assign) after ${mutationOf(log).id}`]);
    expect(queried(log)!.cause?.rule).toBe('Ticket.assignee changed');
    // `assignee { id name }`: the patch shows Ada at once, nothing is asked.
    log.clear();
    await seen.mutate(assignNamed, 'assign', { id: 't1', member: 'm1' });
    await until(() => expect(text()).toBe('ticket: t1 Printer OPEN Ada;'), 150);
    await settle();
    expect(sent(log)).toEqual(['mutation assign (call)']);
    expect(mutationOf(log).skipped).toEqual([
      { operation: 'TicketQuery', variables: { id: 't1', run }, rule: 'patched' },
    ]);
    // A result that sets the link to null: asked again.
    log.clear();
    await seen.mutate(assignNamed, 'assign', { id: 't1', member: null });
    await until(() => expect(text()).toBe('ticket: t1 Printer OPEN nobody;'));
    expect(log.find((entry) => entry.kind === 'query')?.cause?.rule).toBe('Ticket.assignee changed');
  });

  it('asks a query it left alone once when a later result needs it: the cache let go of its result', async () => {
    const server = helpdeskServer();
    const log = start(server.client(), h(Ticket, { key: 'a', artifact: ticketQuery, id: 't1', label: 'ticket' }));
    await shown('ticket: t1 Printer OPEN Ada;');
    await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
    await settle();
    expect(server.after('TicketQuery')).toEqual([]);
    log.clear();
    // urql's document cache dropped TicketQuery's result when it asked after setStatus: it does not ask now.
    await seen.mutate(assign, 'assign', { id: 't1', member: 'm2' });
    await until(() => expect(text()).toBe('ticket: t1 Printer CLOSED Grace;'));
    expect(sent(log)).toEqual([
      'mutation assign (call)',
      `query TicketQuery (mutation: assign) after ${mutationOf(log).id}`,
    ]);
    expect(queried(log)!.cause).toEqual({ name: 'assign', rule: 'Ticket.assignee changed' });
  });

  it('decides through a payload wrapper, a list of objects and a union member', async () => {
    const server = helpdeskServer();
    const log = start(server.client(), h(Ticket, { key: 'a', artifact: ticketQuery, id: 't1', label: 'ticket' }));
    await shown('ticket: t1 Printer OPEN Ada;');
    log.clear();
    await seen.mutate(setStatusPayload, 'setStatusPayload', { id: 't1', status: 'PENDING' });
    await until(() => expect(text()).toBe('ticket: t1 Printer PENDING Ada;'), 150);
    await seen.mutate(closeAll, 'closeAll', {});
    await until(() => expect(text()).toBe('ticket: t1 Printer CLOSED Ada;'), 150);
    await seen.mutate(touch, 'touch', { id: 't1' });
    await until(() => expect(text()).toBe('ticket: t1 Printer! CLOSED Ada;'), 150);
    await settle();
    expect(server.after('TicketQuery')).toEqual([]);
    expect(
      log.filter((entry) => entry.kind === 'mutation').map((entry) => entry.skipped?.map((skip) => skip.rule)),
    ).toEqual([['patched'], ['patched'], ['patched']]);
  });

  it('decides each query on its own: one anchored on the object, one a list of its type', async () => {
    const server = helpdeskServer();
    const log = start(
      server.client(),
      h(Ticket, { key: 'a', artifact: ticketQuery, id: 't1', label: 'ticket' }),
      h(Tickets, { key: 'list' }),
    );
    await shown('ticket: t1 Printer OPEN Ada;list: t1 Printer OPEN, t2 Login OPEN;');
    log.clear();
    await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
    await until(
      () => expect(text()).toBe('ticket: t1 Printer CLOSED Ada;list: t1 Printer CLOSED, t2 Login OPEN;'),
      150,
    );
    await until(() => expect(sent(log)).toHaveLength(2));
    await settle();
    expect(sent(log)).toEqual([
      'mutation setStatus (call)',
      `query TicketsQuery (mutation: setStatus) after ${mutationOf(log).id}`,
    ]);
    expect(mutationOf(log).skipped?.map((skip) => skip.operation)).toEqual(['TicketQuery']);
  });

  it('asks as before a query compiled without the lists, mounted next to one with them', async () => {
    const server = helpdeskServer();
    const log = start(
      server.client(),
      h(Ticket, { key: 'a', artifact: ticketQuery, id: 't1', label: 'ticket' }),
      h(Ticket, { key: 'b', artifact: ticketQueryUnlisted, id: 't1', label: 'old' }),
    );
    await shown('ticket: t1 Printer OPEN Ada;old: t1 Printer OPEN Ada;');
    log.clear();
    await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
    await until(() => expect(sent(log)).toHaveLength(2));
    await settle();
    expect(sent(log)).toEqual([
      'mutation setStatus (call)',
      `query UnlistedQuery (mutation: setStatus) after ${mutationOf(log).id}`,
    ]);
    // No rule of tactiql's decided: the cache asked it by the types it can hold.
    expect(queried(log)!.cause?.rule).toBe('it can hold Customer, Member, Ticket');
  });

  it('changes nothing for a mutation whose result has no keyed object: nothing asked, and the note says so', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const server = helpdeskServer();
    const log = start(server.client(), h(Ticket, { key: 'a', artifact: ticketQuery, id: 't1', label: 'ticket' }));
    await shown('ticket: t1 Printer OPEN Ada;');
    log.clear();
    await seen.mutate(markRead, 'markRead', { id: 't1' });
    await settle();
    expect(sent(log)).toEqual(['mutation markRead (call)']);
    expect(mutationOf(log).skipped).toBeUndefined();
    expect(warn.mock.calls.map(([message]) => String(message))).toEqual([
      expect.stringMatching(/^tactiql: markRead\(\) returns no object \(MarkRead\)/),
    ]);
  });

  it("shows the server's values where an optimistic value said otherwise", async () => {
    const server = helpdeskServer();
    server.locked.add('t1');
    const held = gate();
    server.hold = (request) => (request.operation === 'SetStatusOptimistic' ? held.promise : undefined);
    const log = start(server.client(), h(Ticket, { key: 'a', artifact: ticketQuery, id: 't1', label: 'ticket' }));
    await shown('ticket: t1 Printer OPEN Ada;');
    log.clear();
    const done = seen.mutate(
      setStatusOptimistic,
      'setStatus',
      { id: 't1', status: 'CLOSED' },
      { optimistic: { id: 't1', status: 'CLOSED' } },
    );
    await until(() => expect(text()).toBe('ticket: t1 Printer CLOSED Ada;'));
    held.release();
    await done;
    await until(() => expect(text()).toBe('ticket: t1 Printer OPEN Ada;'));
    await settle();
    expect(server.after('TicketQuery')).toEqual([]);
    expect(text()).toBe('ticket: t1 Printer OPEN Ada;');
  });

  it('never shows an answer older than the result: a refetch sent before it settled answers after it', async () => {
    const server = helpdeskServer();
    const log = start(server.client(), h(Ticket, { key: 'a', artifact: ticketQuery, id: 't1', label: 'ticket' }));
    await shown('ticket: t1 Printer OPEN Ada;');
    const held = gate();
    server.hold = (request) => (request.operation === 'TicketQuery' ? held.promise : undefined);
    // Sent before the mutation, answered (with OPEN) after its result.
    const refreshed = bindings.refetch(seen.queries.get('ticket'));
    await until(() => expect(server.requests.filter((request) => request.operation === 'TicketQuery')).toHaveLength(2));
    log.clear();
    await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
    await until(() => expect(text()).toBe('ticket: t1 Printer CLOSED Ada;'), 150);
    held.release();
    await refreshed;
    await settle();
    expect(text()).toBe('ticket: t1 Printer CLOSED Ada;');
    // Nothing more was asked: the patch stays over the late answer, which agrees once the server has it.
    expect(sent(log)).toEqual(['mutation setStatus (call)']);
  });

  it('refetch names the types to ask as before, and false asks nothing', async () => {
    const server = helpdeskServer();
    const log = start(server.client(), h(Ticket, { key: 'a', artifact: ticketQuery, id: 't1', label: 'ticket' }));
    await shown('ticket: t1 Printer OPEN Ada;');
    log.clear();
    await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' }, { refetch: ['Customer'] });
    await until(() => expect(server.after('TicketQuery', 1)).toHaveLength(1));
    log.clear();
    await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'OPEN' }, { refetch: false });
    await until(() => expect(text()).toBe('ticket: t1 Printer OPEN Ada;'), 150);
    await settle();
    expect(server.after('TicketQuery', 2)).toEqual([]);
    // The request log says the option is why.
    expect(mutationOf(log).skipped?.map((skip) => `${skip.operation}: ${skip.rule}`)).toEqual([
      'TicketQuery: refetch: false',
    ]);
  });

  it('changes nothing with Graphcache: it asks nothing again by type, a list neither', async () => {
    const server = helpdeskServer();
    // The viewer too: a link to a member the result only names (no words, nothing asked).
    const log = start(
      server.client(graphcache()),
      h(Ticket, { key: 'a', artifact: ticketQuery, id: 't1', label: 'ticket' }),
      h(Tickets, { key: 'list' }),
      h(Viewer, { key: 'v' }),
    );
    await shown('ticket: t1 Printer OPEN Ada;list: t1 Printer OPEN, t2 Login OPEN;viewer: Ada;');
    log.clear();
    await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
    await until(() =>
      expect(text()).toBe('ticket: t1 Printer CLOSED Ada;list: t1 Printer CLOSED, t2 Login OPEN;viewer: Ada;'),
    );
    await settle();
    expect(sent(log)).toEqual(['mutation setStatus (call)']);
    expect(mutationOf(log).skipped).toBeUndefined();
  });
  it('asks again where the result moves a union link to a member of another type, and shows the former one until the answer', async () => {
    const server = helpdeskServer();
    const log = start(server.client(), h(ContactOf, { key: 'a', artifact: contactQuery, id: 't1' }));
    await shown('contact: Lin;');
    const held = gate();
    server.hold = (request) => (request.operation === 'ContactQuery' ? held.promise : undefined);
    log.clear();
    // The result has the company's id and name; the query reads its domain too, selected only on a Company.
    await seen.mutate(switchContact, 'switchContact', { id: 't1', to: 'co1' });
    await until(() => expect(server.after('ContactQuery')).toHaveLength(1));
    await settle();
    // Until the answer: the person, never a company without its domain.
    expect(text()).toBe('contact: Lin;');
    expect(queried(log)!.cause?.rule).toBe('Ticket.contact changed');
    expect(mutationOf(log).skipped).toBeUndefined();
    held.release();
    await until(() => expect(text()).toBe('contact: Acme acme.test;'));
  });

  it('asks again where a union link one object further changes member, and where a null link gets one', async () => {
    const server = helpdeskServer();
    const log = start(
      server.client(),
      h(ContactOf, { key: 'a', artifact: assigneeContactQuery, id: 't1' }),
      h(ContactOf, { key: 'b', artifact: contactQuery, id: 't2' }),
    );
    await shown('assignee: Ada Lin;contact: none;');
    const held = gate();
    server.hold = (request) =>
      request.operation === 'AssigneeContactQuery' || request.operation === 'ContactQuery' ? held.promise : undefined;
    log.clear();
    // Grace, with her name and her company's id and name: the query reads the company's domain.
    await seen.mutate(assignWithContact, 'assign', { id: 't1', member: 'm2' });
    await until(() => expect(server.after('AssigneeContactQuery')).toHaveLength(1));
    expect(queried(log)!.cause?.rule).toBe('Ticket.assignee changed');
    // t2 had no contact: the company is set where the query had none.
    log.clear();
    await seen.mutate(switchContact, 'switchContact', { id: 't2', to: 'co1' });
    await until(() => expect(server.after('ContactQuery', 2)).toHaveLength(1));
    expect(queried(log)!.cause?.rule).toBe('Ticket.contact changed');
    await settle();
    expect(text()).toBe('assignee: Ada Lin;contact: none;');
    held.release();
    await until(() => expect(text()).toBe('assignee: Grace Acme acme.test;contact: Acme acme.test;'));
  });

  it('shows the former object until the answer where an optimistic value or the result carries the new one in part', async () => {
    const server = helpdeskServer();
    const log = start(
      server.client(),
      h(ContactOf, { key: 'a', artifact: contactQuery, id: 't1' }),
      h(Ticket, { key: 'b', artifact: ticketQuery, id: 't2', label: 'ticket' }),
    );
    await shown('contact: Lin;ticket: t2 Login OPEN Grace;');
    const mutationHeld = gate();
    const queryHeld = gate();
    server.hold = (request) =>
      request.operation === 'SwitchContactOptimistic'
        ? mutationHeld.promise
        : request.operation === 'ContactQuery' || request.operation === 'TicketQuery'
          ? queryHeld.promise
          : undefined;
    log.clear();
    // A company without its domain, while the server holds the answer: the person stays.
    const done = seen.mutate(
      switchContactOptimistic,
      'switchContact',
      { id: 't1', to: 'co1' },
      { optimistic: { id: 't1', contact: { __typename: 'Company', id: 'co1', name: 'Acme' } } },
    );
    await settle();
    expect(text()).toBe('contact: Lin;ticket: t2 Login OPEN Grace;');
    mutationHeld.release();
    await done;
    await until(() => expect(server.after('ContactQuery')).toHaveLength(1));
    // The ticket query holds t2, not the result's t1: left alone.
    expect(mutationOf(log).skipped).toEqual([
      { operation: 'TicketQuery', variables: { id: 't2', run }, rule: 'holds none of its objects' },
    ]);
    // `assignee { id }`: Ada by her id only, so Grace stays until the ticket's answer.
    await seen.mutate(assign, 'assign', { id: 't2', member: 'm1' });
    await until(() => expect(server.after('TicketQuery', 2)).toHaveLength(1));
    await settle();
    expect(text()).toBe('contact: Lin;ticket: t2 Login OPEN Grace;');
    queryHeld.release();
    await until(() => expect(text()).toBe('contact: Acme acme.test;ticket: t2 Login OPEN Ada;'));
  });

  it('asks again after a mutation with refetch: false, at the next mutation that needs it: false is for that one only', async () => {
    const server = helpdeskServer();
    const log = start(
      server.client(),
      h(Ticket, { key: 'a', artifact: timelineQuery, id: 't1', label: 'timeline' }),
      h(Ticket, { key: 'b', artifact: ticketQueryUnlisted, id: 't1', label: 'unlisted' }),
    );
    await shown('timeline: t1 opened;unlisted: t1 Printer OPEN Ada;');
    await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'PENDING' }, { refetch: false });
    await settle();
    expect(server.after('TimelineQuery')).toEqual([]);
    expect(server.after('UnlistedQuery')).toEqual([]);
    expect(text()).toBe('timeline: t1 opened;unlisted: t1 Printer PENDING Ada;');
    log.clear();
    // urql's document cache let go of both results at the first mutation: it does not ask them now.
    await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
    await until(() =>
      expect(text()).toBe('timeline: t1 opened/status PENDING/status CLOSED;unlisted: t1 Printer CLOSED Ada;'),
    );
    await until(() => expect(sent(log)).toHaveLength(3));
    await settle();
    const id = mutationOf(log).id;
    expect(sent(log).sort()).toEqual(
      [
        'mutation setStatus (call)',
        `query TimelineQuery (mutation: setStatus) after ${id}`,
        `query UnlistedQuery (mutation: setStatus) after ${id}`,
      ].sort(),
    );
    expect(log.find((entry) => entry.operation === 'TimelineQuery')!.cause?.rule).toBe('reads Ticket.timeline(first:)');
  });

  it('asks again after a mutation whose refetch named other types, at the next mutation that needs it', async () => {
    const server = helpdeskServer();
    const log = start(
      server.client(),
      h(Ticket, { key: 'a', artifact: timelineQuery, id: 't1', label: 'timeline' }),
      h(Assigned, { key: 'b' }),
    );
    await shown('timeline: t1 opened;assigned: Ada t1 Printer OPEN;');
    log.clear();
    // `refetch: ['Member']`: the viewer's query is asked, the timeline left out.
    await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'PENDING' }, { refetch: ['Member'] });
    await until(() => expect(server.after('AssignedQuery')).toHaveLength(1));
    await settle();
    expect(server.after('TimelineQuery')).toEqual([]);
    log.clear();
    await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
    await until(() =>
      expect(text()).toBe('timeline: t1 opened/status PENDING/status CLOSED;assigned: Ada t1 Printer CLOSED;'),
    );
    expect(server.after('TimelineQuery', 2)).toHaveLength(1);
  });

  it('asks nothing with Graphcache after refetch: false, asks what shows a field the result does not carry once after the next, and changes nothing where a union link changes member', async () => {
    const server = helpdeskServer();
    const log = start(
      server.client(graphcache()),
      h(Ticket, { key: 'a', artifact: timelineQuery, id: 't1', label: 'timeline' }),
      h(ContactOf, { key: 'b', artifact: contactQuery, id: 't1' }),
    );
    await shown('timeline: t1 opened;contact: Lin;');
    await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'PENDING' }, { refetch: false });
    await settle();
    // Graphcache updates the ticket and keeps the timeline it has: `refetch: false` asks nothing.
    expect(server.after('TimelineQuery')).toEqual([]);
    expect(text()).toBe('timeline: t1 opened;contact: Lin;');
    // The next mutation returns the ticket without its timeline, which the query shows: asked once.
    log.clear();
    await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
    await until(() => expect(text()).toBe('timeline: t1 opened/status PENDING/status CLOSED;contact: Lin;'));
    // The contact's request changes nothing on the screen: it is waited for in the log.
    await until(() => expect(sent(log)).toHaveLength(3));
    await settle();
    expect(server.after('TimelineQuery')).toHaveLength(1);
    // Each query shows a field of the ticket the result does not carry: the timeline, the contact.
    const id = mutationOf(log).id;
    expect(sent(log).sort()).toEqual([
      'mutation setStatus (call)',
      `query ContactQuery (mutation: setStatus) after ${id}`,
      `query TimelineQuery (mutation: setStatus) after ${id}`,
    ]);
    expect(log.find((entry) => entry.operation === 'TimelineQuery' && entry.outcome === 'network')!.cause?.rule).toBe(
      'reads Ticket.timeline(…)',
    );
    log.clear();
    await seen.mutate(switchContact, 'switchContact', { id: 't1', to: 'co1' });
    await until(() => expect(text()).toBe('timeline: t1 opened/status PENDING/status CLOSED;contact: Acme acme.test;'));
    expect(mutationOf(log).skipped).toBeUndefined();
  });
  it('asks again a query whose root field takes the key and another argument: the object may stop matching it', async () => {
    const server = helpdeskServer();
    const log = start(server.client(), h(Open, { key: 'a' }));
    await shown('open: t1 OPEN;');
    log.clear();
    // `openTicket(id:, status: "OPEN")` answers null once the ticket is closed: the patch cannot show that.
    await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
    await until(() => expect(text()).toBe('open: not found;'));
    expect(queried(log)!.cause?.rule).toBe('openTicket(run:status:) may stop matching');
    expect(mutationOf(log).skipped).toBeUndefined();
  });

  it('asks again with Graphcache a query whose root field takes the key and another argument: the cache keeps the link', async () => {
    const server = helpdeskServer();
    const log = start(server.client(graphcache()), h(Open, { key: 'a' }));
    await shown('open: t1 OPEN;');
    log.clear();
    await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
    await until(() => expect(text()).toBe('open: not found;'));
    await until(() => expect(sent(log)).toHaveLength(2));
    await settle();
    expect(sent(log)).toEqual([
      'mutation setStatus (call)',
      `query OpenTicketQuery (mutation: setStatus) after ${mutationOf(log).id}`,
    ]);
    expect(log.find((entry) => entry.operation === 'OpenTicketQuery' && entry.outcome === 'network')!.cause?.rule).toBe(
      'openTicket(run:status:) may stop matching',
    );
  });

  it('asks again where the result moves a link to an object whose own link it carries by key only, where the query had none', async () => {
    const server = helpdeskServer();
    const log = start(server.client(), h(Managed, { key: 'a' }));
    await shown('managed: Ada / -;');
    const held = gate();
    server.hold = (request) => (request.operation === 'ManagerQuery' ? held.promise : undefined);
    log.clear();
    // Grace with her name, and her manager Pat by his id: the query reads the manager's name.
    await seen.mutate(assignWithManager, 'assign', { id: 't1', member: 'm2' });
    await until(() => expect(server.after('ManagerQuery')).toHaveLength(1));
    expect(queried(log)!.cause?.rule).toBe('Ticket.assignee changed');
    expect(mutationOf(log).skipped).toBeUndefined();
    await settle();
    // Until the answer: Ada, never Grace with a manager without a name.
    expect(text()).toBe('managed: Ada / -;');
    held.release();
    await until(() => expect(text()).toBe('managed: Grace / Pat;'));
  });

  it('says where a query is asked only for an object the result names by key: the requests a stricter rule would save', async () => {
    const server = helpdeskServer();
    const log = start(server.client(), h(Viewer, { key: 'v' }), h(Assigned, { key: 'a' }));
    await shown('viewer: Ada;assigned: Ada t1 Printer OPEN;');
    log.clear();
    // `assignee { id }` names Grace, whom the viewer query does not hold: asked for that alone;
    // the assigned ticket for a link to a ticket the result carries.
    await seen.mutate(setStatus, 'setStatus', { id: 't2', status: 'CLOSED' });
    await until(() => expect(server.after('ViewerQuery')).toHaveLength(1));
    await until(() => expect(server.after('AssignedQuery')).toHaveLength(1));
    const rules = () =>
      Object.fromEntries(
        log.filter((entry) => entry.kind === 'query').map((entry) => [entry.operation, entry.cause?.rule]),
      );
    expect(rules()).toEqual({
      ViewerQuery: 'link to Member (Member only named by the result)',
      AssignedQuery: 'link to Ticket',
    });
    // `assignee { id name }`: the result says something of the member; the words are the rule's alone.
    log.clear();
    await seen.mutate(assignNamed, 'assign', { id: 't1', member: 'm1' });
    await until(() => expect(server.after('ViewerQuery')).toHaveLength(2));
    await until(() => expect(rules().ViewerQuery).toBe('link to Member'));
  });

  it('leaves a link alone where the result names by key an object the query holds: no link of it moved', async () => {
    const server = helpdeskServer();
    const log = start(server.client(), h(Viewer, { key: 'v' }), h(Assigned, { key: 'a' }));
    await shown('viewer: Ada;assigned: Ada t1 Printer OPEN;');
    log.clear();
    // `assignee { id }` names Ada, the viewer both queries hold: the viewer is not asked; the
    // assigned ticket is, for a link to a ticket the result carries.
    await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
    await until(() => expect(server.after('AssignedQuery')).toHaveLength(1));
    await settle();
    expect(server.after('ViewerQuery')).toHaveLength(0);
    expect(log.filter((entry) => entry.kind === 'query').map((entry) => [entry.operation, entry.cause?.rule])).toEqual([
      ['AssignedQuery', 'link to Ticket'],
    ]);
    expect(mutationOf(log).skipped).toEqual([
      { operation: 'ViewerQuery', variables: { run }, rule: 'holds the Member the result names' },
    ]);
  });

  /** The same request as a component's `Ticket`, read as signals (`api.live()`): what it shows, and how to stop it. */
  const live = (client: Client, artifact: OperationArtifact, id: string) => {
    const reader = connect(client).live(
      {
        artifact,
        arity: 1,
        variables: (arg: unknown) => [{ id: arg, run }, arg],
        read: (data: unknown) => (data as { ticket: Shown }).ticket,
      },
      id,
    );
    const stop = effect(() => void reader.data.value);
    return {
      text: () => describeTicket(reader.data.peek() as Shown | undefined),
      stop: () => (stop(), reader.dispose()),
    };
  };

  it('decides a request a component and a signal both read for each: left alone when both are patched, asked once when both ask', async () => {
    const server = helpdeskServer();
    const client = server.client();
    const log = start(
      client,
      h(Ticket, { key: 'a', artifact: ticketQuery, id: 't1', label: 'ticket' }),
      h(Ticket, { key: 'n', artifact: noteQuery, id: 't1', label: 'note' }),
    );
    const signals = [live(client, ticketQuery, 't1'), live(client, noteQuery, 't1')];
    await shown('ticket: t1 Printer OPEN Ada;note: t1 OPEN note vip;');
    await until(() =>
      expect(signals.map((signal) => signal.text())).toEqual(['t1 Printer OPEN Ada', 't1 OPEN note vip']),
    );
    log.clear();
    server.tickets.find((ticket) => ticket.id === 't1')!.internalNote = 'call back';
    await seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' });
    await until(() => expect(text()).toBe('ticket: t1 Printer CLOSED Ada;note: t1 CLOSED note call back;'));
    await until(() =>
      expect(signals.map((signal) => signal.text())).toEqual(['t1 Printer CLOSED Ada', 't1 CLOSED note call back']),
    );
    await until(() => expect(server.after('NoteQuery')).toHaveLength(1));
    await settle();
    // The ticket: patched for the component and the signal, not asked. The note: one request for both.
    expect(server.after('TicketQuery')).toEqual([]);
    expect(server.after('NoteQuery')).toHaveLength(1);
    expect(mutationOf(log).skipped).toEqual([
      { operation: 'TicketQuery', variables: { id: 't1', run }, rule: 'patched' },
    ]);
    expect(queried(log)!.cause?.rule).toBe('reads Ticket.internalNote');
    for (const signal of signals) signal.stop();
  });

  /** `{ insert: { into: ticket.comments, value, at: 'end' } }` as the compiler writes it: the server adds a comment last. */
  const intoComments = (id: string, text: string) => {
    const ticket = seen.queries.get(`comments ${id}`) as object;
    return {
      insert: {
        into: { parent: ticket, key: 'comments', type: 'Comment' },
        value: { __typename: 'Comment', id: temporaryId(), text },
        at: 'end',
      },
    };
  };

  it('asks the list an insert names and a query of its parent the result only names, and leaves a query of another ticket alone', async () => {
    const server = helpdeskServer();
    const log = start(
      server.client(),
      h(Comments, { key: 'c', id: 't1' }),
      h(Ticket, { key: 'b', artifact: noteQuery, id: 't1', label: 'note' }),
      h(Ticket, { key: 'a', artifact: ticketQuery, id: 't2', label: 'other' }),
    );
    await shown('comments: t1 OPEN first;note: t1 OPEN note vip;other: t2 Login OPEN Grace;');
    log.clear();
    // The comment, and its ticket by key: the list it goes in, and what else of the ticket changed, are the server's to say.
    await seen.mutate(addCommentLinked, 'addComment', { ticket: 't1', text: 'second' }, intoComments('t1', 'second'));
    await until(() => expect(server.after('CommentsQuery')).toHaveLength(1));
    await until(() =>
      expect(text()).toBe('comments: t1 OPEN first/second;note: t1 OPEN note vip;other: t2 Login OPEN Grace;'),
    );
    // The note's request changes nothing on the screen: it is waited for in the log.
    await until(() => expect(log.filter((entry) => entry.kind === 'query')).toHaveLength(2));
    await settle();
    const rules = Object.fromEntries(
      log.filter((entry) => entry.kind === 'query').map((entry) => [entry.operation, entry.cause?.rule]),
    );
    expect(rules).toEqual({ CommentsQuery: 'inserts into Ticket.comments', NoteQuery: 'inserts into Ticket.comments' });
    expect(mutationOf(log).skipped).toEqual([
      { operation: 'TicketQuery', variables: { id: 't2', run }, rule: 'holds none of its objects' },
    ]);
  });

  it('asks a list of the type that the insert does not name: the result cannot say it is not in it', async () => {
    const server = helpdeskServer();
    const log = start(server.client(), h(Comments, { key: 'c', id: 't1' }), h(Comments, { key: 'd', id: 't2' }));
    await shown('comments: t1 OPEN first;comments: t2 OPEN ;');
    log.clear();
    await seen.mutate(addComment, 'addComment', { ticket: 't1', text: 'second' }, intoComments('t1', 'second'));
    await until(() => expect(server.after('CommentsQuery')).toHaveLength(2));
    await until(() => expect(text()).toBe('comments: t1 OPEN first/second;comments: t2 OPEN ;'));
    const rules = Object.fromEntries(
      log
        .filter((entry) => entry.kind === 'query')
        .map((entry) => [(entry.variables as { id: string }).id, entry.cause?.rule]),
    );
    expect(rules).toEqual({ t1: 'inserts into Ticket.comments', t2: 'list of Comment' });
  });

  it('leaves the list an insert names alone when the result carries it whole: the patch shows what a request would bring', async () => {
    const server = helpdeskServer();
    const log = start(server.client(), h(Comments, { key: 'c', id: 't1' }));
    await shown('comments: t1 OPEN first;');
    log.clear();
    await seen.mutate(
      addCommentToTicket,
      'addCommentToTicket',
      { ticket: 't1', text: 'second' },
      intoComments('t1', 'second'),
    );
    await until(() => expect(text()).toBe('comments: t1 OPEN first/second;'));
    await settle();
    expect(sent(log)).toEqual(['mutation addCommentToTicket (call)']);
    expect(mutationOf(log).skipped).toEqual([
      { operation: 'CommentsQuery', variables: { id: 't1', run }, rule: 'patched' },
    ]);
    // A list the result's does not match (another comment came in meanwhile): asked.
    log.clear();
    server.tickets.find((ticket) => ticket.id === 't1')!.comments = ['c1', 'c2', 'c9'];
    server.comments.set('c9', 'elsewhere');
    await seen.mutate(
      addCommentToTicket,
      'addCommentToTicket',
      { ticket: 't1', text: 'third' },
      intoComments('t1', 'third'),
    );
    await until(() => expect(text()).toBe('comments: t1 OPEN first/second/elsewhere/third;'));
    expect(queried(log)!.cause?.rule).toBe('inserts into Ticket.comments');
  });

  it('asks a query that holds what a mutation removes: the server says what it shows now (here: none)', async () => {
    const server = helpdeskServer();
    const log = start(
      server.client(),
      h(Ticket, { key: 'a', artifact: ticketQuery, id: 't1', label: 'gone' }),
      h(Ticket, { key: 'b', artifact: ticketQuery, id: 't2', label: 'other' }),
      h(Tickets, { key: 'list' }),
    );
    await shown('gone: t1 Printer OPEN Ada;other: t2 Login OPEN Grace;list: t1 Printer OPEN, t2 Login OPEN;');
    log.clear();
    await seen.mutate(
      deleteTicket,
      'deleteTicket',
      { id: 't1' },
      { remove: (seen.queries.get('gone') as { ticket: unknown }).ticket },
    );
    await until(() => expect(text()).toBe('gone: -;other: t2 Login OPEN Grace;list: t2 Login OPEN;'));
    // The removal shows before the server is asked: both requests are waited for in the log.
    await until(() => expect(log.filter((entry) => entry.kind === 'query')).toHaveLength(2));
    await settle();
    const rules = Object.fromEntries(
      log
        .filter((entry) => entry.kind === 'query')
        .map((entry) => [`${entry.operation} ${(entry.variables as { id?: string }).id ?? ''}`, entry.cause?.rule]),
    );
    expect(rules).toEqual({ 'TicketQuery t1': 'Ticket removed', 'TicketsQuery ': 'Ticket removed' });
    expect(mutationOf(log).skipped).toEqual([
      { operation: 'TicketQuery', variables: { id: 't2', run }, rule: 'holds none of its objects' },
    ]);
  });

  /**
   * Lets a mutation's held result go as the screen commits (`window`): in a layout effect, after
   * the render committed and before the hooks' effects ran (urql's hook subscribes in one), so
   * the result lands in between. Otherwise in a passive effect, once they ran. `order` says which.
   */
  function Gate({ window, release, order }: { window: boolean; release: () => void; order: string[] }) {
    view.effects!.useLayoutEffect(() => {
      order.push('commit');
      if (window) release();
    }, []);
    view.effects!.useEffect(() => {
      order.push('effects');
      if (!window) release();
    }, []);
    return null;
  }
  /** Ticket t1, committing with the gate. */
  function Committing({
    artifact,
    gate: opens,
  }: {
    artifact: OperationArtifact;
    gate: { window: boolean; release: () => void; order: string[] };
  }) {
    const query = startQuery(artifact, { id: 't1', run });
    return h('p', null, `ticket: ${describeTicket(query.ticket as Shown)};`, h(Gate, opens));
  }
  interface Committed {
    /** The screen's result lands as it commits, before urql's hook subscribes; else after. */
    window: boolean;
    /** The screen's query loads while the mutation runs (`network`), or mounts from the cache, the mutation running. */
    from: 'network' | 'cache';
    options?: object;
    /** Changes the server once the mutation is sent. */
    change?: (server: ReturnType<typeof helpdeskServer>) => void;
    /** The requests the mutation causes, waited for in the log before the pause that shows no other follows. */
    asks?: number;
  }
  /**
   * A screen (ticket t1, under a boundary of its own) whose query commits while a mutation's
   * result is on its way, next to ticket t2, shown before the mutation. What is asked again,
   * what the mutation's entry says it left alone and what shows must not depend on whether the
   * result lands as the screen commits or once urql's hook subscribed.
   */
  const committing = async (
    exchanges: readonly Exchange[],
    artifact: OperationArtifact,
    operation: string,
    how: Committed,
  ) => {
    const server = helpdeskServer();
    const client = server.client(exchanges);
    const order: string[] = [];
    const result = gate();
    const first = gate();
    const other = h(Ticket, { key: 'b', artifact: ticketQuery, id: 't2', label: 'other' });
    const screen = h(
      Suspense,
      { key: 'a', fallback: h('p', null, 'Loading') },
      h(Committing, { artifact, gate: { window: how.window, release: result.release, order } }),
    );
    const mutator = h(Mutator, { key: 'mutator' });
    const log = start(client, other);
    await shown('other: t2 Login OPEN Grace;');
    if (how.from === 'cache') {
      // The screen's query answered and was let go of (another page): the cache holds its result.
      view.render(app(client, [other, h(Ticket, { key: 'c', artifact, id: 't1', label: 'ticket' }), mutator]));
      await until(() => expect(text()).toMatch(/;ticket: t1 /));
      await painted();
      view.render(app(client, [other, mutator]));
      await painted();
    }
    let held = false;
    server.hold = (request) =>
      request.operation === 'SetStatus'
        ? result.promise
        : how.from === 'network' && !held && request.operation === operation && request.variables.id === 't1'
          ? ((held = true), first.promise)
          : undefined;
    const before = server.requests.length;
    if (how.from === 'network') {
      view.render(app(client, [other, screen, mutator]));
      await until(() => expect(held).toBe(true));
    }
    log.clear();
    const done = seen
      .mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' }, how.options)
      .then(() => void order.push('answered'));
    await until(() => expect(server.requests.at(-1)?.operation).toBe('SetStatus'));
    // The server answers 5 ms after a request arrives at the earliest: past that, a held answer goes as the gate lets it.
    await new Promise((resolve) => setTimeout(resolve, 10));
    const sentAt = server.requests.length;
    how.change?.(server);
    if (how.from === 'network') first.release();
    else view.render(app(client, [other, screen, mutator]));
    await done;
    await until(() => expect(order).toContain('effects'));
    await painted();
    await until(() => expect(sent(log)).toHaveLength(1 + (how.asks ?? 0)));
    await settle();
    const outcome = {
      order,
      text: text(),
      asked:
        [...server.requests.slice(before, sentAt - 1), ...server.requests.slice(sentAt)].filter(
          (request) => request.variables.id === 't1',
        ).length - (how.from === 'network' ? 1 : 0),
      sent: sent(log).map((line) => line.replace(/ after \d+$/, '')),
      skipped: mutationOf(log).skipped?.map(
        (skip) => `${skip.operation} ${(skip.variables as { id: string }).id}: ${skip.rule}`,
      ),
    };
    view.unmount();
    return outcome;
  };
  /** The same screen with the result landing as it commits and after urql's hook subscribed: the outcome, the same both ways. */
  const bothWays = async (
    exchanges: () => readonly Exchange[],
    artifact: OperationArtifact,
    operation: string,
    how: Omit<Committed, 'window'>,
  ) => {
    const early = await committing(exchanges(), artifact, operation, { ...how, window: true });
    const late = await committing(exchanges(), artifact, operation, { ...how, window: false });
    expect(early.order).toEqual(['commit', 'answered', 'effects']);
    expect(late.order).toEqual(['commit', 'effects', 'answered']);
    const { order: _early, ...inWindow } = early;
    const { order: _late, ...after } = late;
    expect(inWindow).toEqual(after);
    return after;
  };
  const documentCache = () => [cacheExchange, afterCacheExchange()];
  const closedBy = (server: ReturnType<typeof helpdeskServer>) =>
    void (server.tickets[0]!.internalNote = 'closed by Ada');

  it('decides a query that commits while the result is on its way as a mounted one: refetch: false asks nothing, before urql subscribes or after', async () => {
    for (const from of ['cache', 'network'] as const) {
      expect(
        await bothWays(documentCache, ticketQuery, 'TicketQuery', { from, options: { refetch: false } }),
        from,
      ).toEqual({
        text: 'other: t2 Login OPEN Grace;ticket: t1 Printer CLOSED Ada;',
        asked: 0,
        sent: ['mutation setStatus (call)'],
        skipped: ['TicketQuery t2: refetch: false', 'TicketQuery t1: refetch: false'],
      });
    }
  });

  it('decides a query that commits while the result is on its way as a mounted one: one the result patched is left alone, before urql subscribes or after', async () => {
    for (const from of ['cache', 'network'] as const) {
      expect(await bothWays(documentCache, ticketQuery, 'TicketQuery', { from }), from).toEqual({
        text: 'other: t2 Login OPEN Grace;ticket: t1 Printer CLOSED Ada;',
        asked: 0,
        sent: ['mutation setStatus (call)'],
        skipped: ['TicketQuery t2: holds none of its objects', 'TicketQuery t1: patched'],
      });
    }
  });

  it('decides a query that commits while the result is on its way as a mounted one: one it asks is asked once, for the mutation, before urql subscribes or after', async () => {
    for (const from of ['cache', 'network'] as const) {
      expect(await bothWays(documentCache, noteQuery, 'NoteQuery', { from, change: closedBy, asks: 1 }), from).toEqual({
        text: 'other: t2 Login OPEN Grace;ticket: t1 CLOSED note closed by Ada;',
        asked: 1,
        sent: ['mutation setStatus (call)', 'query NoteQuery (mutation: setStatus)'],
        skipped: ['TicketQuery t2: holds none of its objects'],
      });
    }
  });

  it('decides a query that commits while the result is on its way the same with Graphcache, before urql subscribes or after', async () => {
    const withGraphcache = () => [graphcache(), afterCacheExchange()];
    for (const from of ['cache', 'network'] as const) {
      for (const options of [{ refetch: false }, undefined]) {
        expect(
          await bothWays(withGraphcache, ticketQuery, 'TicketQuery', { from, options }),
          `${from} ${JSON.stringify(options)}`,
        ).toEqual({
          text: 'other: t2 Login OPEN Grace;ticket: t1 Printer CLOSED Ada;',
          asked: 0,
          sent: ['mutation setStatus (call)'],
          skipped: undefined,
        });
      }
      // The note is a field the result does not carry, of a ticket it returns: asked once, for the mutation.
      expect(await bothWays(withGraphcache, noteQuery, 'NoteQuery', { from, change: closedBy, asks: 1 }), from).toEqual(
        {
          text: 'other: t2 Login OPEN Grace;ticket: t1 CLOSED note closed by Ada;',
          asked: 1,
          sent: ['mutation setStatus (call)', 'query NoteQuery (mutation: setStatus)'],
          skipped: undefined,
        },
      );
    }
  });

  /** A second reader of ticket t1's comments, committing with the gate. */
  function CommentsCommitting({ gate: opens }: { gate: { window: boolean; release: () => void; order: string[] } }) {
    return h('div', null, h(Comments, { id: 't1' }), h(Gate, opens));
  }
  /**
   * The comments of t1 shown, an insert into them with `refetch: false` on its way, and a second
   * reader of the same query mounting: the result lands as it commits (`window`) or once urql's
   * hook subscribed. What goes to the server must not depend on which. `asks`: the requests
   * the insert causes, waited for in the log before the pause that shows no other follows.
   */
  const insertWhileMounting = async (exchanges: readonly Exchange[], window: boolean, asks: number) => {
    const server = helpdeskServer();
    const client = server.client(exchanges);
    const order: string[] = [];
    const result = gate();
    const shownList = h(Comments, { key: 'c', id: 't1' });
    const mutator = h(Mutator, { key: 'mutator' });
    const log = start(client, shownList);
    await shown('comments: t1 OPEN first;');
    server.hold = (request) => (request.operation === 'AddCommentLinked' ? result.promise : undefined);
    const before = server.requests.length;
    log.clear();
    const insert = { ...intoComments('t1', 'second'), refetch: false };
    const done = seen
      .mutate(addCommentLinked, 'addComment', { ticket: 't1', text: 'second' }, insert)
      .then(() => void order.push('answered'));
    await until(() => expect(server.requests.at(-1)?.operation).toBe('AddCommentLinked'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = h(
      Suspense,
      { key: 'second', fallback: h('p', null, 'Loading') },
      h(CommentsCommitting, { gate: { window, release: result.release, order } }),
    );
    view.render(app(client, [shownList, second, mutator]));
    await done;
    await until(() => expect(order).toContain('effects'));
    await painted();
    await until(() => expect(sent(log)).toHaveLength(1 + asks));
    await settle();
    const outcome = {
      order,
      text: text(),
      asked: server.requests
        .slice(before)
        .filter((request) => request.operation !== 'AddCommentLinked')
        .map((request) => request.operation),
      sent: sent(log).map((line) => line.replace(/ after \d+$/, '')),
    };
    view.unmount();
    return outcome;
  };

  it('asks the same for an insert with refetch: false whether a second reader of the list mounts as the result lands or after: no request for the mount', async () => {
    // With the document cache an insert with refetch: false asks nothing: the comment the server
    // returns takes the row's place. Graphcache asks a list of the type of an object new to it by
    // itself: one request, for the mutation. Either way, the same as the result lands or after.
    for (const [name, exchanges, asked] of [
      ['document cache', documentCache, []],
      ['Graphcache', () => [graphcache(), afterCacheExchange()], ['CommentsQuery']],
    ] as const) {
      const early = await insertWhileMounting(exchanges(), true, asked.length);
      const late = await insertWhileMounting(exchanges(), false, asked.length);
      expect(early.order, name).toEqual(['commit', 'answered', 'effects']);
      expect(late.order, name).toEqual(['commit', 'effects', 'answered']);
      for (const outcome of [early, late]) {
        expect(
          { text: outcome.text, asked: outcome.asked, sent: outcome.sent },
          `${name} ${outcome.order.join(' ')}`,
        ).toEqual({
          text: 'comments: t1 OPEN first/second;comments: t1 OPEN first/second;',
          asked,
          sent: ['mutation addComment (call)', ...asked.map(() => 'query CommentsQuery (mutation: addComment)')],
        });
      }
    }
  });

  it('changes nothing with Graphcache for a mutation that inserts or removes', async () => {
    const server = helpdeskServer();
    const log = start(
      server.client(graphcache()),
      h(Comments, { key: 'c', id: 't1' }),
      h(Ticket, { key: 'a', artifact: ticketQuery, id: 't2', label: 'other' }),
    );
    await shown('comments: t1 OPEN first;other: t2 Login OPEN Grace;');
    log.clear();
    // The insert's list is asked by tactiql itself, as before; nothing by type.
    await seen.mutate(
      addCommentToTicket,
      'addCommentToTicket',
      { ticket: 't1', text: 'second' },
      intoComments('t1', 'second'),
    );
    await until(() => expect(text()).toBe('comments: t1 OPEN first/second;other: t2 Login OPEN Grace;'));
    // The list's request is waited for, not given a fixed time: on a busy machine it goes out later than `settle` waits.
    await until(() => expect(sent(log)).toHaveLength(2));
    await settle();
    expect(sent(log)).toEqual([
      'mutation addCommentToTicket (call)',
      `query CommentsQuery (mutation: addCommentToTicket) after ${mutationOf(log).id}`,
    ]);
    expect(mutationOf(log).skipped).toBeUndefined();
  });
}
