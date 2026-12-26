/**
 * `patch` on a mutation call: objects the result does not return (and the root's own values),
 * shown while the mutation runs, taken back when it fails; once it succeeds, the queries that
 * show a field it wrote that the result does not carry are asked again, and the request log
 * says why (`cause.rule`: `patch writes Ticket.commentCount`). Each scenario is written as the
 * order of events it forces: the patch shows, the result arrives, the queries are asked, by
 * name. Each runs with urql's document cache and with Graphcache, in React and Preact
 * (`react-patch.test.ts`, `preact-patch.test.ts`).
 */
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import type { Client } from '@urql/core';
import { effect } from '@preact/signals-core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { painted } from './preact-frames.ts';
import { temporaryId, type OperationArtifact } from '../src/index.ts';
import { requestLog, lineOf, type RequestLog } from '../src/testing.ts';
import { connect } from '../src/signals.ts';
import {
  addComment,
  addCommentToTicketCounted,
  close,
  closeAll,
  commentCountQuery,
  commentsQuery,
  deleteTicket,
  helpdeskServer,
  openCountQuery,
  patched,
  setStatusOptimistic,
  setStatusPayload,
  ticketQuery,
  ticketsQuery,
} from './helpdesk.ts';
import { gate, watchdog } from './optimistic.ts';
import type { Bindings, View } from './scenarios.ts';
import { until } from './scenarios.ts';

type Mutate = (artifact: OperationArtifact, field: string, variables: object, options?: object) => Promise<unknown>;
interface Shown {
  id: string;
  subject?: string;
  status?: string;
  assignee?: { name: string } | null;
}

export function patchScenarios(view: Omit<View, 'reset'>, bindings: Bindings): void {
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
  let run = 7000;

  const describeTicket = (ticket: Shown | null | undefined) => {
    if (!ticket) return '-';
    const parts = [ticket.id];
    if ('subject' in ticket) parts.push(ticket.subject!);
    if ('status' in ticket) parts.push(ticket.status!);
    if ('assignee' in ticket) parts.push(ticket.assignee?.name ?? 'nobody');
    return parts.join(' ');
  };
  function Ticket({ id }: { id: string }) {
    const query = startQuery(ticketQuery, { id, run });
    return h('p', null, `ticket: ${describeTicket(query.ticket as Shown)};`);
  }
  function Tickets() {
    const tickets = startQuery(ticketsQuery, { run }).tickets as Shown[];
    return h('p', null, `list: ${tickets.map(describeTicket).join(', ')};`);
  }
  function CommentCount({ id }: { id: string }) {
    const query = startQuery(commentCountQuery, { id, run });
    seen.queries.set(`count ${id}`, query);
    const ticket = query.ticket as { id: string; commentCount: number };
    return h('p', null, `count: ${ticket.id} ${ticket.commentCount};`);
  }
  function OpenCount() {
    const query = startQuery(openCountQuery, { run });
    return h('p', null, `open: ${query.openCount as number};`);
  }
  function Comments({ id }: { id: string }) {
    const ticket = startQuery(commentsQuery, { id, run }).ticket as { id: string; comments: { text: string }[] };
    seen.queries.set(`comments ${id}`, ticket);
    return h('p', null, `comments: ${ticket.comments.map((comment) => comment.text).join('/')};`);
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
  const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
  const shown = async (expected: string) => {
    await until(() => expect(text()).toBe(expected));
    // Preact runs a mount's effects after its frame.
    await painted();
  };
  const mutationOf = (log: RequestLog) => log.find((entry) => entry.kind === 'mutation')!;
  /**
   * The queries the mutation asked the server again, by name, with the rule's words: what the
   * request log says (`-` where it gives none: none does now). Graphcache's own runs of a key from its data are not requests.
   */
  const asked = (log: RequestLog) =>
    log
      .filter((entry) => entry.kind === 'query' && entry.reason === 'mutation' && entry.outcome === 'network')
      .map((entry) => `${entry.operation}: ${entry.cause?.rule ?? '-'}`)
      .sort();
  /** The mutation's answer is held until `release`: the patch shows meanwhile. */
  const holding = (server: ReturnType<typeof helpdeskServer>, operation: string) => {
    const held = gate();
    const before = server.hold;
    server.hold = (request) => (request.operation === operation ? held.promise : before(request));
    return held;
  };

  for (const cache of ['document', 'Graphcache'] as const) {
    const client = (server: ReturnType<typeof helpdeskServer>) =>
      server.client(cache === 'Graphcache' ? graphcache() : undefined);

    it(`[${cache}] alone, on a mutation that returns an object: the patch shows, the result arrives, the query that shows the field is asked`, async () => {
      const server = helpdeskServer();
      const log = start(client(server), h(CommentCount, { key: 'c', id: 't1' }));
      await shown('count: t1 1;');
      log.clear();
      const held = holding(server, 'AddComment');
      const done = seen.mutate(
        patched(addComment),
        'addComment',
        { ticket: 't1', text: 'second' },
        { patch: { __typename: 'Ticket', id: 't1', commentCount: 2 } },
      );
      // 1. The patch shows while the mutation runs.
      await until(() => expect(text()).toBe('count: t1 2;'));
      expect(asked(log)).toEqual([]);
      // 2. The result (the comment) arrives; 3. the count's query is asked: the result does not carry it.
      held.release();
      await done;
      await until(() => expect(server.after('CommentCountQuery')).toHaveLength(1));
      await settle();
      expect(asked(log)).toEqual(['CommentCountQuery: patch writes Ticket.commentCount']);
      expect(text()).toBe('count: t1 2;');
    });

    it(`[${cache}] beside optimistic: both show, the result patches what it returns, and only the query of the patched root value is asked`, async () => {
      const server = helpdeskServer();
      const log = start(client(server), h(Ticket, { key: 't', id: 't1' }), h(OpenCount, { key: 'o' }));
      await shown('ticket: t1 Printer OPEN Ada;open: 2;');
      log.clear();
      const held = holding(server, 'SetStatus');
      const done = seen.mutate(
        patched(setStatusOptimistic),
        'setStatus',
        { id: 't1', status: 'CLOSED' },
        {
          optimistic: { id: 't1', status: 'CLOSED' },
          patch: { __typename: 'Query', openCount: 1 },
        },
      );
      await until(() => expect(text()).toBe('ticket: t1 Printer CLOSED Ada;open: 1;'));
      held.release();
      await done;
      await until(() => expect(server.after('OpenCountQuery')).toHaveLength(1));
      await settle();
      expect(asked(log)).toEqual(['OpenCountQuery: patch writes Query.openCount']);
      // The ticket query: patched in full by the result (urql's document cache would have asked it).
      expect(mutationOf(log).skipped?.map((skip) => `${skip.operation}: ${skip.rule}`)).toEqual(
        cache === 'document' ? ['TicketQuery: patched'] : undefined,
      );
      expect(text()).toBe('ticket: t1 Printer CLOSED Ada;open: 1;');
    });

    it(`[${cache}] beside insert: the comment and the count show, then the list and the count are asked, each for its own reason`, async () => {
      const server = helpdeskServer();
      const log = start(client(server), h(Comments, { key: 'l', id: 't1' }), h(CommentCount, { key: 'c', id: 't1' }));
      await shown('comments: first;count: t1 1;');
      log.clear();
      const held = holding(server, 'AddComment');
      const into = { parent: seen.queries.get('comments t1'), key: 'comments', type: 'Comment' };
      const done = seen.mutate(
        patched(addComment),
        'addComment',
        { ticket: 't1', text: 'second' },
        {
          insert: { into, value: { __typename: 'Comment', id: temporaryId(), text: 'second' }, at: 'end' },
          patch: { __typename: 'Ticket', id: 't1', commentCount: 2 },
        },
      );
      await until(() => expect(text()).toBe('comments: first/second;count: t1 2;'));
      held.release();
      await done;
      await until(() => expect(server.after('CommentCountQuery')).toHaveLength(1));
      await until(() => expect(server.after('CommentsQuery')).toHaveLength(1));
      await settle();
      expect(asked(log)).toEqual(
        cache === 'document'
          ? ['CommentCountQuery: patch writes Ticket.commentCount', 'CommentsQuery: inserts into Ticket.comments']
          : // Graphcache's own ask of a list of the new comment's type: the cache's words (QA9 F).
            ['CommentCountQuery: patch writes Ticket.commentCount', 'CommentsQuery: it can hold Comment'],
      );
      expect(text()).toBe('comments: first/second;count: t1 2;');
    });

    it(`[${cache}] beside remove: the row goes and the count drops, then the list and the count are asked`, async () => {
      const server = helpdeskServer();
      const log = start(client(server), h(Tickets, { key: 'l' }), h(OpenCount, { key: 'o' }));
      await shown('list: t1 Printer OPEN, t2 Login OPEN;open: 2;');
      log.clear();
      const held = holding(server, 'DeleteTicket');
      const done = seen.mutate(
        patched(deleteTicket),
        'deleteTicket',
        { id: 't1' },
        {
          remove: { __typename: 'Ticket', id: 't1' },
          patch: { __typename: 'Query', openCount: 1 },
        },
      );
      await until(() => expect(text()).toBe('list: t2 Login OPEN;open: 1;'));
      held.release();
      await done;
      await until(() => expect(server.after('OpenCountQuery')).toHaveLength(1));
      await settle();
      expect(asked(log)).toEqual(
        // Graphcache: the list a removal hides the row from is asked by tactiql itself, as it is without a patch.
        cache === 'document'
          ? ['OpenCountQuery: patch writes Query.openCount', 'TicketsQuery: Ticket removed']
          : ['OpenCountQuery: patch writes Query.openCount', 'TicketsQuery: Ticket removed'],
      );
      expect(text()).toBe('list: t2 Login OPEN;open: 1;');
    });

    it(`[${cache}] on a mutation that returns a list: the result patches the rows, the root's value is asked`, async () => {
      const server = helpdeskServer();
      const log = start(client(server), h(Tickets, { key: 'l' }), h(OpenCount, { key: 'o' }));
      await shown('list: t1 Printer OPEN, t2 Login OPEN;open: 2;');
      log.clear();
      const held = holding(server, 'CloseAll');
      const done = seen.mutate(patched(closeAll), 'closeAll', {}, { patch: { __typename: 'Query', openCount: 0 } });
      await until(() => expect(text()).toBe('list: t1 Printer OPEN, t2 Login OPEN;open: 0;'));
      held.release();
      await done;
      await until(() => expect(text()).toBe('list: t1 Printer CLOSED, t2 Login CLOSED;open: 0;'));
      await until(() => expect(server.after('OpenCountQuery')).toHaveLength(1));
      await settle();
      expect(asked(log)).toEqual(
        cache === 'document'
          ? ['OpenCountQuery: patch writes Query.openCount', 'TicketsQuery: list of Ticket']
          : ['OpenCountQuery: patch writes Query.openCount'],
      );
    });

    it(`[${cache}] on a mutation that returns a payload wrapper: the ticket from the payload, the count asked`, async () => {
      const server = helpdeskServer();
      const log = start(client(server), h(Ticket, { key: 't', id: 't1' }), h(OpenCount, { key: 'o' }));
      await shown('ticket: t1 Printer OPEN Ada;open: 2;');
      log.clear();
      const held = holding(server, 'SetStatusPayload');
      const done = seen.mutate(
        patched(setStatusPayload),
        'setStatusPayload',
        { id: 't1', status: 'CLOSED' },
        { patch: { __typename: 'Query', openCount: 1 } },
      );
      await until(() => expect(text()).toBe('ticket: t1 Printer OPEN Ada;open: 1;'));
      held.release();
      await done;
      await until(() => expect(text()).toBe('ticket: t1 Printer CLOSED Ada;open: 1;'));
      await until(() => expect(server.after('OpenCountQuery')).toHaveLength(1));
      await settle();
      expect(asked(log)).toEqual(['OpenCountQuery: patch writes Query.openCount']);
    });

    it(`[${cache}] on a mutation that returns a scalar: the ticket and the count show, then both are asked, each by the field it shows`, async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const server = helpdeskServer();
      const log = start(client(server), h(Ticket, { key: 't', id: 't1' }), h(OpenCount, { key: 'o' }));
      await shown('ticket: t1 Printer OPEN Ada;open: 2;');
      log.clear();
      const held = holding(server, 'Close');
      const done = seen.mutate(
        patched(close),
        'close',
        { id: 't1' },
        {
          patch: [
            { __typename: 'Ticket', id: 't1', status: 'CLOSED' },
            { __typename: 'Query', openCount: 1 },
          ],
        },
      );
      await until(() => expect(text()).toBe('ticket: t1 Printer CLOSED Ada;open: 1;'));
      held.release();
      await done;
      await until(() => expect(server.after('TicketQuery')).toHaveLength(1));
      await until(() => expect(server.after('OpenCountQuery')).toHaveLength(1));
      await settle();
      expect(asked(log)).toEqual([
        'OpenCountQuery: patch writes Query.openCount',
        'TicketQuery: patch writes Ticket.status',
      ]);
      expect(text()).toBe('ticket: t1 Printer CLOSED Ada;open: 1;');
      // A patch says what the mutation changes: no note that it changes nothing.
      expect(warn).not.toHaveBeenCalled();
    });

    it(`[${cache}] where the result carries the field: its value shows and nothing is asked for it`, async () => {
      const server = helpdeskServer();
      const log = start(client(server), h(CommentCount, { key: 'c', id: 't1' }));
      await shown('count: t1 1;');
      log.clear();
      const held = holding(server, 'AddCommentToTicketCounted');
      // The patch says 3; the server, which has two comments then, says 2.
      const done = seen.mutate(
        patched(addCommentToTicketCounted),
        'addCommentToTicket',
        { ticket: 't1', text: 'second' },
        { patch: { __typename: 'Ticket', id: 't1', commentCount: 3 } },
      );
      await until(() => expect(text()).toBe('count: t1 3;'));
      held.release();
      await done;
      await until(() => expect(text()).toBe('count: t1 2;'));
      await settle();
      expect(sent(log)).toEqual(['mutation addCommentToTicket (call)']);
      expect(mutationOf(log).skipped?.map((skip) => `${skip.operation}: ${skip.rule}`)).toEqual(
        cache === 'document' ? ['CommentCountQuery: patched'] : undefined,
      );
    });

    it(`[${cache}] with refetch: false: nothing is asked, and the patch stays until a request from after the mutation answers`, async () => {
      const server = helpdeskServer();
      const log = start(client(server), h(CommentCount, { key: 'c', id: 't1' }));
      await shown('count: t1 1;');
      log.clear();
      // The patch says 5: no request replaces it.
      await seen.mutate(
        patched(addComment),
        'addComment',
        { ticket: 't1', text: 'second' },
        { patch: { __typename: 'Ticket', id: 't1', commentCount: 5 }, refetch: false },
      );
      await settle();
      await settle();
      expect(sent(log)).toEqual(['mutation addComment (call)']);
      expect(text()).toBe('count: t1 5;');
      // A request sent after it, here the app's own refetch: the server's value.
      await bindings.refetch(seen.queries.get('count t1'));
      await until(() => expect(text()).toBe('count: t1 2;'));
    });

    it(`[${cache}] a failure takes the patch back, and nothing is asked`, async () => {
      const server = helpdeskServer();
      const log = start(client(server), h(CommentCount, { key: 'c', id: 't1' }), h(OpenCount, { key: 'o' }));
      await shown('count: t1 1;open: 2;');
      log.clear();
      const held = holding(server, 'AddComment');
      server.fail = (request) => request.operation === 'AddComment';
      const done = seen.mutate(
        patched(addComment),
        'addComment',
        { ticket: 't1', text: 'second' },
        {
          patch: [
            { __typename: 'Ticket', id: 't1', commentCount: 2 },
            { __typename: 'Query', openCount: 3 },
          ],
        },
      );
      await until(() => expect(text()).toBe('count: t1 2;open: 3;'));
      held.release();
      await expect(done).rejects.toThrow('The server is down');
      await until(() => expect(text()).toBe('count: t1 1;open: 2;'));
      await settle();
      expect(asked(log)).toEqual([]);
    });

    it(`[${cache}] a second mutation's patch of the same field while the first is on its way: the later shows, and stays until the server's answer`, async () => {
      const server = helpdeskServer();
      const log = start(client(server), h(CommentCount, { key: 'c', id: 't1' }));
      await shown('count: t1 1;');
      log.clear();
      const first = gate();
      const second = gate();
      server.hold = (request) =>
        request.operation === 'AddComment'
          ? request.variables.text === 'second'
            ? first.promise
            : second.promise
          : undefined;
      const a = seen.mutate(
        patched(addComment),
        'addComment',
        { ticket: 't1', text: 'second' },
        { patch: { __typename: 'Ticket', id: 't1', commentCount: 2 } },
      );
      await until(() => expect(text()).toBe('count: t1 2;'));
      const b = seen.mutate(
        patched(addComment),
        'addComment',
        { ticket: 't1', text: 'third' },
        { patch: { __typename: 'Ticket', id: 't1', commentCount: 3 } },
      );
      await until(() => expect(text()).toBe('count: t1 3;'));
      // The first answers: the second's patch is still on its way, and shows.
      first.release();
      await a;
      await settle();
      expect(text()).toBe('count: t1 3;');
      second.release();
      await b;
      await until(() => expect(server.after('CommentCountQuery', 2).length).toBeGreaterThan(0));
      await settle();
      expect(text()).toBe('count: t1 3;');
      // The count is asked once both settled, by the rule (patch writes it): not after the first, while the second's
      // patch of the same field still runs (a request then settles nothing). Its answer has both comments.
      expect(asked(log)).toEqual(['CommentCountQuery: patch writes Ticket.commentCount']);
    });

    it(`[${cache}] a signal reading the query (api.live): the patch shows in it, and its query is asked`, async () => {
      const server = helpdeskServer();
      const c = client(server);
      const log = start(c, h(CommentCount, { key: 'c', id: 't2' }));
      const reader = connect(c).live(
        {
          artifact: commentCountQuery,
          arity: 1,
          variables: (id: unknown) => [{ id, run }, id],
          read: (data: unknown) => (data as { ticket: { commentCount: number } }).ticket.commentCount,
        },
        't1',
      );
      const stop = effect(() => void reader.data.value);
      try {
        await shown('count: t2 0;');
        await until(() => expect(reader.data.peek()).toBe(1));
        log.clear();
        const held = holding(server, 'AddComment');
        const done = seen.mutate(
          patched(addComment),
          'addComment',
          { ticket: 't1', text: 'second' },
          { patch: { __typename: 'Ticket', id: 't1', commentCount: 2 } },
        );
        await until(() => expect(reader.data.peek()).toBe(2));
        held.release();
        await done;
        await until(() => expect(server.after('CommentCountQuery')).toHaveLength(1));
        await settle();
        expect(asked(log)).toEqual(['CommentCountQuery: patch writes Ticket.commentCount']);
        expect(server.after('CommentCountQuery')[0]!.variables).toEqual({ id: 't1', run });
        expect(reader.data.peek()).toBe(2);
      } finally {
        stop();
        reader.dispose();
      }
    });

    it(`[${cache}] api.mutation outside components: the patch reaches the mounted queries the same way`, async () => {
      const server = helpdeskServer();
      const c = client(server);
      const log = start(c, h(CommentCount, { key: 'c', id: 't1' }), h(OpenCount, { key: 'o' }));
      await shown('count: t1 1;open: 2;');
      log.clear();
      const held = holding(server, 'AddComment');
      const done = connect(c).mutation(
        patched(addComment),
        'addComment',
        { ticket: 't1', text: 'second' },
        {
          patch: [{ __typename: 'Ticket', id: 't1', commentCount: 2 }],
        },
      );
      await until(() => expect(text()).toBe('count: t1 2;open: 2;'));
      held.release();
      await done;
      await until(() => expect(server.after('CommentCountQuery')).toHaveLength(1));
      await settle();
      expect(asked(log)).toEqual(['CommentCountQuery: patch writes Ticket.commentCount']);
    });
  }

  it('[Graphcache] its own updates config keeps working beside a patch: the updater adds the comment to the list, the patch writes the count', async () => {
    const server = helpdeskServer();
    const updated: string[] = [];
    const cache = graphcache({
      updates: {
        Mutation: {
          addComment(result, args, store) {
            const ticket = { __typename: 'Ticket', id: (args as { ticket: string }).ticket };
            const comments = (store.resolve(ticket, 'comments') as string[] | null) ?? [];
            const comment = store.keyOfEntity(
              (result as { addComment: { __typename: string; id: string } }).addComment,
            )!;
            updated.push(comment);
            store.link(ticket, 'comments', [...comments, comment]);
          },
        },
      },
    });
    const log = start(
      server.client(cache),
      h(Comments, { key: 'l', id: 't1' }),
      h(CommentCount, { key: 'c', id: 't1' }),
    );
    await shown('comments: first;count: t1 1;');
    log.clear();
    const held = holding(server, 'AddComment');
    const done = seen.mutate(
      patched(addComment),
      'addComment',
      { ticket: 't1', text: 'second' },
      { patch: { __typename: 'Ticket', id: 't1', commentCount: 2 } },
    );
    // 1. The patch shows; the list waits for the result (Graphcache's updater runs on it).
    await until(() => expect(text()).toBe('comments: first;count: t1 2;'));
    expect(updated).toEqual([]);
    // 2. The result arrives: the updater links the comment into the list, from Graphcache's own data.
    held.release();
    await done;
    await until(() => expect(text()).toBe('comments: first/second;count: t1 2;'));
    expect(updated).toEqual(['Comment:c2']);
    // 3. The count's query is asked for the patch; the list is not: the updater wrote it.
    await until(() => expect(server.after('CommentCountQuery')).toHaveLength(1));
    await settle();
    expect(asked(log)).toEqual(['CommentCountQuery: patch writes Ticket.commentCount']);
    expect(text()).toBe('comments: first/second;count: t1 2;');
  });
}
