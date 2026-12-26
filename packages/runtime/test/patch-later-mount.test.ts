/**
 * `patch` on a mutation call, past the mutation: what a query that mounts later from the cache
 * does (the staleness rule, per field: a patch that writes `Ticket.commentCount` makes older
 * the cached data that shows a ticket's `commentCount`, and one of `Query.openCount` the data
 * that reads `openCount`), two patches of one field, and `api.mutation` with nothing mounted.
 * React and Preact, urql's document cache and Graphcache.
 */
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { frameworks, mount, sleep } from './framework-views.ts';
import {
  addComment,
  commentCountQuery,
  helpdeskServer,
  openCountQuery,
  patched,
  setStatus,
  ticketQuery,
} from './helpdesk.ts';
import { gate } from './optimistic.ts';
import { until } from './scenarios.ts';
import { lineOf, requestLog } from '../src/testing.ts';
import { connect } from '../src/client.ts';

const clear: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of clear.splice(0)) cleanup();
  vi.restoreAllMocks();
});
let run = 94000;

describe.each(frameworks)('patch, later mounts: %s', (framework) => {
  describe.each([
    ['document cache', undefined],
    ['Graphcache', () => graphcache()],
  ] as const)('%s', (_name, cache) => {
    function setup() {
      const view = mount(framework);
      clear.push(view.unmount);
      const server = helpdeskServer();
      const client = server.client(cache?.());
      const seen: { mutate?: any } = {};
      const mine = ++run;
      const { h } = view;
      function CommentCount() {
        const ticket = view.bindings.startQuery(commentCountQuery, { id: 't1', run: mine }).ticket as {
          commentCount: number;
        };
        return h('p', null, `count: ${ticket.commentCount};`);
      }
      function OpenCount({ at = mine }: { at?: number }) {
        return h(
          'p',
          null,
          `open: ${view.bindings.startQuery(openCountQuery, { run: at }, { keepPrevious: true }).openCount};`,
        );
      }
      function Ticket() {
        const ticket = view.bindings.startQuery(ticketQuery, { id: 't1', run: mine }).ticket as { status: string };
        return h('p', null, `status: ${ticket.status};`);
      }
      function Mutator() {
        seen.mutate = view.bindings.startMutation();
        return null;
      }
      const show = (...children: any[]) => view.render(client, ...children, h(Mutator, { key: 'm' }));
      const holding = (operation: string, nth = 1) => {
        const held = gate();
        const before = server.hold;
        let count = 0;
        server.hold = (request) =>
          request.operation === operation && ++count === nth ? held.promise : before(request);
        return held;
      };
      const log = requestLog(client);
      const lines = () => log.map(lineOf);
      return { view, h, server, client, seen, show, holding, log, lines, CommentCount, OpenCount, Ticket, mine };
    }

    it('a query not mounted when a patch writes a root value it has cached asks once when it mounts', async () => {
      const { view, h, server, seen, show, lines, OpenCount, Ticket } = setup();
      // Route A shows the count; route B shows the ticket, and closes it with the count patched.
      show(h(OpenCount, { key: 'o' }));
      await until(() => expect(view.text()).toBe('open: 2;'));
      show(h(Ticket, { key: 't' }));
      await until(() => expect(view.text()).toBe('status: OPEN;'));
      await seen.mutate(
        patched(setStatus),
        'setStatus',
        { id: 't1', status: 'CLOSED' },
        { patch: { __typename: 'Query', openCount: 1 } },
      );
      await until(() => expect(view.text()).toBe('status: CLOSED;'));
      await sleep(40);
      // Back to route A.
      show(h(OpenCount, { key: 'o' }));
      await until(() => expect(view.text()).toBe('open: 1;'));
      await sleep(80);
      expect(server.requests.filter((request) => request.operation === 'OpenCountQuery')).toHaveLength(2);
      expect(lines()).toContain('query OpenCountQuery (stale: patch)');
    });

    it('a query a patch asked again whose request failed keeps the patched value, and asks once on its next mount', async () => {
      const { view, h, server, seen, show, OpenCount, Ticket } = setup();
      const asked = () => server.requests.filter((request) => request.operation === 'OpenCountQuery').length;
      show(h(OpenCount, { key: 'o' }));
      await until(() => expect(view.text()).toBe('open: 2;'));
      server.fail = (request) => request.operation === 'OpenCountQuery';
      await seen.mutate(
        patched(setStatus),
        'setStatus',
        { id: 't1', status: 'CLOSED' },
        { patch: { __typename: 'Query', openCount: 1 } },
      );
      await until(() => expect(asked()).toBe(2));
      await sleep(60);
      expect(view.text()).toBe('open: 1;');
      show(h(Ticket, { key: 't' }));
      await until(() => expect(view.text()).toBe('status: CLOSED;'));
      // The other ticket closed on the server meanwhile.
      server.fail = () => false;
      for (const ticket of server.tickets) ticket.status = 'CLOSED';
      show(h(OpenCount, { key: 'o' }));
      await until(() => expect(view.text()).toBe('open: 0;'));
      await sleep(80);
      expect(asked()).toBe(3);
    });

    it("the same for an object's field (Ticket.commentCount)", async () => {
      const { view, h, server, seen, show, lines, CommentCount, Ticket } = setup();
      show(h(CommentCount, { key: 'c' }));
      await until(() => expect(view.text()).toBe('count: 1;'));
      show(h(Ticket, { key: 't' }));
      await until(() => expect(view.text()).toBe('status: OPEN;'));
      await seen.mutate(
        patched(addComment),
        'addComment',
        { ticket: 't1', text: 'second' },
        { patch: { __typename: 'Ticket', id: 't1', commentCount: 2 } },
      );
      await sleep(40);
      show(h(CommentCount, { key: 'c' }));
      await until(() => expect(view.text()).toBe('count: 2;'));
      await sleep(80);
      expect(server.requests.filter((request) => request.operation === 'CommentCountQuery')).toHaveLength(2);
      expect(lines()).toContain('query CommentCountQuery (stale: patch)');
    });

    it("a patch of a field the result's own object leaves out (setStatus returns the ticket, not its commentCount) that the server does not agree with: the query mounted later asks and shows the server's value, and the next mount asks nothing", async () => {
      const { view, h, server, seen, show, lines, CommentCount, Ticket } = setup();
      show(h(CommentCount, { key: 'c' }));
      await until(() => expect(view.text()).toBe('count: 1;'));
      show(h(Ticket, { key: 't' }));
      await until(() => expect(view.text()).toBe('status: OPEN;'));
      // Comments came on the server meanwhile (3), and the patch's count is a guess that is wrong (5).
      server.tickets[0]!.comments = ['c1', 'c2', 'c3'];
      await seen.mutate(
        patched(setStatus),
        'setStatus',
        { id: 't1', status: 'CLOSED' },
        { patch: { __typename: 'Ticket', id: 't1', commentCount: 5 } },
      );
      await until(() => expect(view.text()).toBe('status: CLOSED;'));
      await sleep(40);
      show(h(CommentCount, { key: 'c' }));
      await until(() => expect(view.text()).toBe('count: 3;'));
      await sleep(80);
      expect(view.text()).toBe('count: 3;');
      expect(server.requests.filter((request) => request.operation === 'CommentCountQuery')).toHaveLength(2);
      // Graphcache kept the count from before (1): the patch of the field makes it older. urql's
      // document cache let go of every result of the mutation's types: the mount misses it.
      if (cache) expect(lines()).toContain('query CommentCountQuery (stale: patch)');
      else expect(lines()).not.toContain('query CommentCountQuery (stale: patch)');
      // The server's answer is newer than the patch: the next mount is answered by the cache.
      show(h(Ticket, { key: 't' }));
      await until(() => expect(view.text()).toBe('status: CLOSED;'));
      show(h(CommentCount, { key: 'c' }));
      await until(() => expect(view.text()).toBe('count: 3;'));
      await sleep(80);
      expect(server.requests.filter((request) => request.operation === 'CommentCountQuery')).toHaveLength(2);
    });

    it('a query of the patched type that does not read the written field mounts from the cache and asks nothing', async () => {
      const { view, h, server, seen, show, CommentCount, Ticket } = setup();
      show(h(Ticket, { key: 't' }));
      await until(() => expect(view.text()).toBe('status: OPEN;'));
      show(h(CommentCount, { key: 'c' }));
      await until(() => expect(view.text()).toBe('count: 1;'));
      await seen.mutate(
        patched(addComment),
        'addComment',
        { ticket: 't1', text: 'second' },
        { patch: { __typename: 'Ticket', id: 't1', commentCount: 2 } },
      );
      await until(() =>
        expect(server.requests.filter((request) => request.operation === 'CommentCountQuery')).toHaveLength(2),
      );
      // The ticket's status: nothing the patch wrote. Its cached answer is as new as before.
      show(h(Ticket, { key: 't' }));
      await until(() => expect(view.text()).toBe('status: OPEN;'));
      await sleep(120);
      expect(server.requests.filter((request) => request.operation === 'TicketQuery')).toHaveLength(1);
    });

    it('a keepPrevious query loading new variables while a root patch confirms (refetch: false) never shows the value from before it', async () => {
      const { view, h, server, seen, show, holding, OpenCount, mine } = setup();
      const texts: string[] = [];
      const record = () => texts.push(view.text());
      show(h(OpenCount, { key: 'o', at: mine }));
      await until(() => expect(view.text()).toBe('open: 2;'));
      // The next variables' answer is computed now (open: 2) and held.
      const held = holding('OpenCountQuery', 2);
      show(h(OpenCount, { key: 'o', at: mine + 1000 }));
      await until(() =>
        expect(server.requests.filter((request) => request.operation === 'OpenCountQuery')).toHaveLength(2),
      );
      // `refetch: false`: nothing asks the new variables again; the patch holds them until newer data.
      await seen.mutate(
        patched(setStatus),
        'setStatus',
        { id: 't1', status: 'CLOSED' },
        { patch: { __typename: 'Query', openCount: 1 }, refetch: false },
      );
      await until(() => expect(view.text()).toBe('open: 1;'));
      // What the screen shows from here on: every node added (a fallback shown for a moment
      // only is seen too), and the text, sampled.
      const observer = new (
        globalThis.window as unknown as { MutationObserver: typeof MutationObserver }
      ).MutationObserver((records) => {
        for (const each of records) for (const node of each.addedNodes) texts.push(node.textContent ?? '');
      });
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      const sampling = setInterval(record, 1);
      try {
        held.release();
        await sleep(150);
        record();
      } finally {
        clearInterval(sampling);
        observer.disconnect();
      }
      expect(view.text()).toBe('open: 1;');
      // Nor the boundary's fallback over the data on screen while the answer from before is asked again.
      expect(texts.filter((text) => text !== 'open: 1;' && text !== 'open: 1' && text !== ';' && text !== '')).toEqual(
        [],
      );
    });

    it("two mutations patch the same field; the first fails while the second runs: the second's value shows, then the server's", async () => {
      const { view, h, server, seen, show, holding, CommentCount } = setup();
      show(h(CommentCount, { key: 'c' }));
      await until(() => expect(view.text()).toBe('count: 1;'));
      const heldA = holding('AddComment', 1);
      const heldB = holding('AddComment', 2);
      server.fail = (request) => request.operation === 'AddComment' && request.variables.text === 'A';
      const a = seen.mutate(
        patched(addComment),
        'addComment',
        { ticket: 't1', text: 'A' },
        { patch: { __typename: 'Ticket', id: 't1', commentCount: 2 } },
      );
      const b = seen.mutate(
        patched(addComment),
        'addComment',
        { ticket: 't1', text: 'B' },
        { patch: { __typename: 'Ticket', id: 't1', commentCount: 3 } },
      );
      await until(() => expect(view.text()).toBe('count: 3;'));
      heldA.release();
      await expect(a).rejects.toThrow();
      expect(view.text()).toBe('count: 3;');
      heldB.release();
      await b;
      // The mutation settles before React commits the refetch. A failed, B added one.
      await until(() => expect(view.text()).toBe('count: 2;'));
      expect(server.after('CommentCountQuery', 2)).toHaveLength(1);
    });

    it("two mutations patch the same field; the second fails while the first runs: the first's value shows again", async () => {
      const { view, h, server, seen, show, holding, CommentCount } = setup();
      show(h(CommentCount, { key: 'c' }));
      await until(() => expect(view.text()).toBe('count: 1;'));
      const heldA = holding('AddComment', 1);
      const heldB = holding('AddComment', 2);
      server.fail = (request) => request.operation === 'AddComment' && request.variables.text === 'B';
      // The first guess differs from the answer, so seeing it cannot pass the check for the refetch.
      const a = seen.mutate(
        patched(addComment),
        'addComment',
        { ticket: 't1', text: 'A' },
        { patch: { __typename: 'Ticket', id: 't1', commentCount: 4 } },
      );
      const b = seen.mutate(
        patched(addComment),
        'addComment',
        { ticket: 't1', text: 'B' },
        { patch: { __typename: 'Ticket', id: 't1', commentCount: 3 } },
      );
      await until(() => expect(view.text()).toBe('count: 3;'));
      heldB.release();
      await expect(b).rejects.toThrow();
      await until(() => expect(view.text()).toBe('count: 4;'));
      heldA.release();
      await a;
      await until(() => expect(view.text()).toBe('count: 2;'));
      expect(server.after('CommentCountQuery', 2)).toHaveLength(1);
    });

    it("the first succeeds while the second still runs: nothing is asked meanwhile and the second's value keeps showing; when it fails, the count is asked and the server's shows", async () => {
      const { view, h, server, seen, show, holding, CommentCount } = setup();
      show(h(CommentCount, { key: 'c' }));
      await until(() => expect(view.text()).toBe('count: 1;'));
      const heldB = holding('AddComment', 2);
      server.fail = (request) => request.operation === 'AddComment' && request.variables.text === 'B';
      const a = seen.mutate(
        patched(addComment),
        'addComment',
        { ticket: 't1', text: 'A' },
        { patch: { __typename: 'Ticket', id: 't1', commentCount: 4 } },
      );
      const b = seen.mutate(
        patched(addComment),
        'addComment',
        { ticket: 't1', text: 'B' },
        { patch: { __typename: 'Ticket', id: 't1', commentCount: 3 } },
      );
      await a;
      // A request while B's patch of the same field runs would settle nothing: none is sent.
      await until(() => expect(view.text()).toBe('count: 3;'));
      expect(server.after('CommentCountQuery')).toHaveLength(0);
      heldB.release();
      await expect(b).rejects.toThrow();
      await until(() => expect(view.text()).toBe('count: 2;'));
      expect(server.after('CommentCountQuery')).toHaveLength(1);
      expect(server.after('CommentCountQuery', 2)).toHaveLength(1);
    });

    it('a patch of an object nothing shows: the mutation resolves, development warns, nothing is asked', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { view, h, server, seen, show, CommentCount } = setup();
      show(h(CommentCount, { key: 'c' }));
      await until(() => expect(view.text()).toBe('count: 1;'));
      const before = server.requests.length;
      await seen.mutate(
        patched(addComment),
        'addComment',
        { ticket: 't2', text: 'x' },
        { patch: { __typename: 'Ticket', id: 'nope', commentCount: 9 } },
      );
      await sleep(80);
      expect(view.text()).toBe('count: 1;');
      expect(server.requests.slice(before).map((each) => each.operation)).toEqual(['AddComment']);
      expect(warn.mock.calls.some((call) => /matched nothing/.test(String(call[0])))).toBe(true);
    });
  });
});

describe.each([
  ['document cache', undefined],
  ['Graphcache', () => graphcache()],
] as const)('patch, api.mutation with nothing mounted (a server, a script): %s', (_name, cache) => {
  it('a cache-first fetch after a patched mutation is not answered with the value from before it', async () => {
    const server = helpdeskServer();
    const client = server.client(cache?.());
    const api = connect(client);
    const mine = ++run;
    const count = {
      arity: 1,
      artifact: commentCountQuery,
      variables: (given: unknown) => [given as Record<string, unknown>, given] as [Record<string, unknown>, unknown],
      read: (data: unknown) => (data as { ticket: { commentCount: number } }).ticket.commentCount,
    };
    expect(await api.fetch(count, { id: 't1', run: mine })).toBe(1);
    await api.mutation(
      patched(addComment),
      'addComment',
      { ticket: 't1', text: 'second' },
      { patch: { __typename: 'Ticket', id: 't1', commentCount: 2 } },
    );
    const after = await api.fetch(count, { id: 't1', run: mine }, { requestPolicy: 'cache-first' });
    expect(after).toBe(2);
  });
});
