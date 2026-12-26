/**
 * What `refetch()` shares and what an answer may replace (see ledger.ts), React and Preact,
 * on the document cache and on Graphcache, each with `afterCacheExchange()` after the cache as
 * `connect()` lists it. The server (`helpdesk.ts`) answers from its state when a request
 * arrives and holds the answer back: a slow response.
 */
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { afterEach, describe, expect, it } from 'vitest';
import { frameworks, mount, sleep } from './framework-views.ts';
import { close, helpdeskServer, setStatus, ticketQuery } from './helpdesk.ts';
import { gate } from './optimistic.ts';
import { until } from './scenarios.ts';
import { cacheExchange, composeExchanges } from '@urql/core';
import { requestLog } from '../src/testing.ts';
import { connect } from '../src/client.ts';
import { afterCacheExchange } from '../src/reasons.ts';

const clear: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of clear.splice(0)) cleanup();
});
let run = 91000;

describe.each(frameworks)('refetch sharing and newer answers: %s', (framework) => {
  describe.each([
    ['document cache', undefined],
    ['Graphcache', () => graphcache()],
  ] as const)('%s', (_name, cache) => {
    function setup() {
      const view = mount(framework);
      clear.push(view.unmount);
      const server = helpdeskServer();
      // As `connect()` lists them: the cache, then `afterCacheExchange()`, then the fetch.
      const client = server.client(composeExchanges([cache?.() ?? cacheExchange, afterCacheExchange()]));
      const seen: { query?: unknown; mutate?: any } = {};
      const mine = ++run;
      function Ticket() {
        const query = view.bindings.startQuery(ticketQuery, { id: 't1', run: mine });
        seen.query = query;
        seen.mutate = view.bindings.startMutation();
        return view.h('p', null, `status: ${(query.ticket as { status: string }).status}`);
      }
      view.render(client, view.h(Ticket, null));
      return { view, server, client, seen, log: requestLog(client) };
    }

    it('S1: refetch() after a mutation that failed on its way back (the server ran it) shows what the server holds, though a refetch from before the mutation is still on its way', async () => {
      const { view, server, seen } = setup();
      await until(() => expect(view.text()).toBe('status: OPEN'));
      // A refresh (a poll, a click on Refresh) goes out and is slow: the server answered it from its state then (OPEN).
      const slow = gate();
      server.hold = (request) =>
        request.operation === 'TicketQuery' &&
        server.requests.filter((each) => each.operation === 'TicketQuery').length === 2
          ? slow.promise
          : undefined;
      const first = view.bindings.refetch(seen.query);
      await until(() => expect(server.requests.filter((each) => each.operation === 'TicketQuery')).toHaveLength(2));
      // The mutation runs on the server, and its response is lost: the call rejects. The guide, Optimistic updates: "nothing is
      // refetched unless the failure came with partial data, so call refetch(query) if the failure may have changed something on the server".
      server.fail = (request) => {
        if (request.operation !== 'SetStatus') return false;
        server.tickets[0]!.status = 'CLOSED';
        return true;
      };
      await expect(seen.mutate(setStatus, 'setStatus', { id: 't1', status: 'CLOSED' })).rejects.toThrow();
      const second = view.bindings.refetch(seen.query);
      await sleep(20);
      slow.release();
      await Promise.all([first, second]);
      await sleep(60);
      // The second refetch was called after the mutation: what it resolves with must be from after it.
      expect(view.text()).toBe('status: CLOSED');
    });

    it('S2: a mutation that returns a scalar, then `await refetch(query)`, while an earlier refresh is still on its way: the screen ends on what the server holds', async () => {
      const { view, server, seen } = setup();
      await until(() => expect(view.text()).toBe('status: OPEN'));
      const slow = gate();
      server.hold = (request) =>
        request.operation === 'TicketQuery' &&
        server.requests.filter((each) => each.operation === 'TicketQuery').length === 2
          ? slow.promise
          : undefined;
      const first = view.bindings.refetch(seen.query);
      await until(() => expect(server.requests.filter((each) => each.operation === 'TicketQuery')).toHaveLength(2));
      await seen.mutate(close, 'close', { id: 't1' }, { refetch: false });
      const second = view.bindings.refetch(seen.query);
      await sleep(20);
      slow.release();
      await Promise.all([first, second]);
      await sleep(60);
      expect(view.text()).toBe('status: CLOSED');
    });

    it("S3: a refresh from before a mutation answers after the mutation's own refetch did: the older answer does not show", async () => {
      const { view, server, seen } = setup();
      await until(() => expect(view.text()).toBe('status: OPEN'));
      const slow = gate();
      server.hold = (request) =>
        request.operation === 'TicketQuery' &&
        server.requests.filter((each) => each.operation === 'TicketQuery').length === 2
          ? slow.promise
          : undefined;
      const first = view.bindings.refetch(seen.query);
      await until(() => expect(server.requests.filter((each) => each.operation === 'TicketQuery')).toHaveLength(2));
      await seen.mutate(close, 'close', { id: 't1' }, { refetch: ['Ticket'] });
      await sleep(60);
      const afterMutation = server.after('TicketQuery').length;
      const before = view.text();
      slow.release();
      await first.catch(() => {});
      await sleep(80);
      // The guide, the cache: "`refetch: ['User']` refetches the queries of exactly those types".
      expect(afterMutation, 'requests of TicketQuery the server got after the mutation answered').toBe(1);
      expect(before).toBe('status: CLOSED');
      expect(view.text()).toBe('status: CLOSED');
    });

    /** A fetch elsewhere (`api.fetch`, `network-only`) on its way and slow; `write` runs before `refetch(query)` is called. */
    async function sharing(
      write: (server: ReturnType<typeof helpdeskServer>, seen: { mutate?: any }) => Promise<void>,
    ) {
      const { view, server, client, seen, log } = setup();
      await until(() => expect(view.text()).toBe('status: OPEN'));
      const slow = gate();
      server.hold = (request) =>
        request.operation === 'TicketQuery' &&
        server.requests.filter((each) => each.operation === 'TicketQuery').length === 2
          ? slow.promise
          : undefined;
      const variables = { id: 't1', run };
      const elsewhere = connect(client).fetch(
        {
          arity: 1,
          artifact: ticketQuery,
          variables: (given: unknown) => [given as Record<string, unknown>, given],
          read: (data: unknown) => data,
        },
        variables,
      );
      await until(() => expect(server.requests.filter((each) => each.operation === 'TicketQuery')).toHaveLength(2));
      await write(server, seen);
      const refreshed = view.bindings.refetch(seen.query);
      await sleep(20);
      slow.release();
      await Promise.all([elsewhere, refreshed]);
      await sleep(60);
      return { view, server, log };
    }

    it("S1b: a fetch elsewhere is on its way and the server changes by another path: refetch(query) shares it, and shows what it answers (sent after this client's last write)", async () => {
      const { view, server } = await sharing(async (server) => {
        // Another tab, a webhook: nothing this client wrote.
        server.tickets[0]!.status = 'CLOSED';
      });
      expect(server.requests.filter((each) => each.operation === 'TicketQuery')).toHaveLength(2);
      expect(view.text()).toBe('status: OPEN');
    });

    it('S1c: a fetch elsewhere is on its way, then this client writes: refetch(query) sends its own and shows what the server holds', async () => {
      const { view, server, log } = await sharing(async (_server, seen) => {
        await seen.mutate(close, 'close', { id: 't1' }, { refetch: false });
      });
      expect(server.after('TicketQuery').length).toBeGreaterThanOrEqual(1);
      expect(view.text()).toBe('status: CLOSED');
      // The fetch's answer came after the refetch's: dropped before any cache stored it.
      // The fetch's answer came after the refetch's: dropped before any cache stored it, or let go of with the key.
      expect(log.find((entry) => entry.operation === 'TicketQuery' && entry.reason === 'call')?.outcome).toMatch(
        /^(superseded|cancelled)$/,
      );
    });
  });
});
