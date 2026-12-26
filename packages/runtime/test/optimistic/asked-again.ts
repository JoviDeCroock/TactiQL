/**
 * What is asked again around a mutation: the pages of a feed when a result names by key an object the
 * feed shows, and a query sent while a mutation runs, raw or let go of before its answer. Run by
 * `suite.ts`.
 */
import { cacheExchange } from '@urql/core';
import { describe, expect, it } from 'vitest';
import { normalizedCache as graphcache } from '../../src/graphcache.ts';
import { toDocument, type OperationArtifact, type Pages } from '../../src/index.ts';
import { lineOf, requestLog } from '../../src/testing.ts';
import {
  type Connection,
  createServer,
  feedQuery,
  gate,
  mutation,
  query,
  show,
  sleep,
  todosQuery,
} from '../optimistic.ts';
import { until } from '../scenarios.ts';
import type { OptimisticSuite } from './suite.ts';

export function askedAgain(suite: OptimisticSuite): void {
  const { view, h, startQuery, startPages, app, seen, Mutator, start, text } = suite;
  describe('a result that names by key an object a feed shows', () => {
    const authoredPages: OperationArtifact = {
      ...query(
        'Authored_feedPagesQuery',
        'query Authored_feedPagesQuery($first: Int!, $after: String) { todoPages(first: $first, after: $after) { __typename ' +
          'edges { __typename cursor node { __typename id text author { __typename id name } } } pageInfo { __typename hasNextPage endCursor } } }',
      ),
      typenames: ['PageInfo', 'Todo', 'TodoConnection', 'TodoEdge', 'User'],
      open: ['[Todo]', 'User from Todo'],
      reads: { Todo: ['author', 'text'], User: ['name'] },
    };
    const comment: OperationArtifact = {
      ...mutation(
        'CommentMutation',
        'mutation CommentMutation($todo: ID!, $body: String!, $author: ID!) { comment(todo: $todo, body: $body, author: $author) { __typename id body author { __typename id } } }',
        false,
      ),
      typenames: ['Comment', 'User'],
      entities: { Comment: { keys: ['id'], fields: ['author', 'body'] }, User: { keys: ['id'], fields: [] } },
    };
    type Authored = {
      edges: { node: { id: string; author: { name: string } | null } }[];
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
    };
    let authored: Pages<Authored> | undefined;
    function Feed() {
      const feed = startPages<Authored>(
        authoredPages,
        (after = null) => [{ first: 2, after }, after],
        (data) => (data as { todoPages: Authored }).todoPages,
        (page) => ((page as Authored).pageInfo.hasNextPage ? (page as Authored).pageInfo.endCursor : null),
      );
      authored = feed;
      return h(
        'p',
        null,
        feed.pages
          .flatMap((page) => page.edges.map((edge) => `${edge.node.id}:${edge.node.author?.name ?? '-'}`))
          .join(' '),
      );
    }
    /** Three loaded pages (t1 t2, t3 t4, t5), the todos by u1 and u2 in turn. */
    const threePages = async (server: ReturnType<typeof createServer>) => {
      server.todos.forEach(
        (todo, index) => (todo.author = { id: `u${(index % 2) + 1}`, name: `user u${(index % 2) + 1}` }),
      );
      const client = server.client(cacheExchange);
      const log = requestLog(client);
      start(client, h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('t1:user u1 t2:user u2'));
      await authored!.loadMore();
      await authored!.loadMore();
      await until(() => expect(text()).toBe('t1:user u1 t2:user u2 t3:user u1 t4:user u2 t5:user u1'));
      log.clear();
      return { log, from: server.requests.length };
    };

    it('sends the mutation and nothing else where it names a user the feed shows', async () => {
      const server = createServer();
      const { log, from } = await threePages(server);
      // u2 is the author of t2 and t4 only: on the first and second page, not the third.
      await seen.mutate(comment, 'comment', { todo: 't1', body: 'Agreed', author: 'u2' });
      await sleep(30);
      expect(server.requests.slice(from).map((request) => request.operation)).toEqual(['CommentMutation']);
      const mutation = log.find((entry) => entry.kind === 'mutation')!;
      expect(mutation.skipped?.map((entry) => `${entry.variables.after ?? null} ${entry.rule}`)).toEqual([
        'null holds the User the result names',
        't2 holds the User the result names',
        't4 holds the User the result names',
      ]);
      log.stop();
    });

    it('asks every page where it names a user the feed does not show: one of its links can point there now', async () => {
      const server = createServer();
      const { log, from } = await threePages(server);
      await seen.mutate(comment, 'comment', { todo: 't1', body: 'Agreed', author: 'u9' });
      await until(() => expect(server.requests.slice(from)).toHaveLength(4));
      await sleep(30);
      expect(server.requests.slice(from).map((request) => request.operation)).toEqual([
        'CommentMutation',
        ...Array(3).fill('Authored_feedPagesQuery'),
      ]);
      expect(new Set(log.filter((entry) => entry.reason === 'mutation').map((entry) => entry.cause?.rule))).toEqual(
        new Set(['link to User from Todo (User only named by the result)']),
      );
      log.stop();
    });
  });

  describe('a query sent while a mutation runs', () => {
    const caches = [
      ['document cache', () => cacheExchange],
      ['Graphcache', () => graphcache()],
    ] as const;
    const strict = (tree: unknown) => (view.StrictMode ? h(view.StrictMode, null, tree) : tree);
    const addTodo: OperationArtifact = {
      ...mutation(
        'AddTodoMutation',
        'mutation AddTodoMutation($text: String!) { addTodo(text: $text) { __typename id done } }',
      ),
      entities: { Todo: { keys: ['id'], fields: ['done'] } },
    };
    function Limited({ limit }: { limit: number }) {
      return h('p', null, show(startQuery(todosQuery, { limit }).todos));
    }
    function Paged({ first }: { first: number }) {
      const feed = startPages<Connection>(
        feedQuery,
        (after = null) => [{ first, after }, after],
        (data) => (data as { todoPages: Connection }).todoPages,
        (page) => ((page as Connection).pageInfo.hasNextPage ? (page as Connection).pageInfo.endCursor : null),
      );
      return h('p', null, show(feed.pages.flatMap((page) => page.edges.map((edge) => edge.node))));
    }
    const shapes = [
      ['a query', (size: number) => h(Limited, { key: 'view', limit: size }), 'limit'],
      ['a feed', (size: number) => h(Paged, { key: 'view', first: size }), 'first'],
    ] as const;
    // `raw`: the app sends the mutation past tactiql (`client.mutation`): it runs all the same.
    // `abandoned`: another one it sent before is let go of before its answer: it runs no more
    // (urql tears no mutation down, and drops its answer).
    const ways = [
      [false, false],
      [true, false],
      [true, true],
    ] as const;
    for (const [cacheName, exchange] of caches) {
      for (const [shape, viewOf, size] of shapes)
        for (const [raw, abandoned] of ways) {
          it(`${cacheName}: ${shape} answered after the mutation${raw ? ' (client.mutation)' : ''}${abandoned ? ', another let go of' : ''} shows the server's data`, async () => {
            const server = createServer();
            const answer = gate();
            const next = gate();
            const never = gate();
            server.hold = ({ operation, variables }) =>
              variables.text === 'abandoned'
                ? never.promise
                : operation === 'AddTodoMutation'
                  ? answer.promise
                  : variables[size] === 2
                    ? next.promise
                    : undefined;
            const client = server.client(exchange());
            const render = (count: number) =>
              view.render(strict(app(client, [viewOf(count), h(Mutator, { key: 'mutator' })])));
            const log = requestLog(client);
            let added: Promise<unknown> | undefined;
            try {
              render(1);
              await until(() => expect(text()).toBe('t1:o'));
              if (abandoned) {
                const sent = server.requests.length;
                const letGo = client.mutation(addTodo.document!, { text: 'abandoned' }).subscribe(() => {});
                await until(() => expect(server.requests.length).toBe(sent + 1));
                letGo.unsubscribe();
                never.release();
                await sleep(20);
              }
              added = raw
                ? client.mutation(addTodo.document!, { text: 'new' }).toPromise()
                : seen.mutate(addTodo, 'addTodo', { text: 'new' }, { refetch: false });
              render(2);
              // React keeps the suspended tree in the document, hidden.
              await until(() => expect(text()).toMatch(/Loading$/));
              answer.release();
              await added;
              next.release();
              // The one let go of ran on the server: its row is first but one.
              const shown = abandoned ? 't7:o t6:o' : 't6:o t1:o';
              await until(() => expect(text()).toBe(shown));
              await sleep(30);
              expect(text()).toBe(shown);
              // Asked again once at most, and only where Graphcache lost the answer. Graphcache
              // asks for the same request at that moment too, and urql sends one of the two (the
              // later replaces the earlier in its queue): the request that goes out keeps the
              // reason it was asked again for, whichever operation carries it (request-tags.test.ts
              // pins that). Under React's Suspense the remounted hook sends the query's request
              // again too: sent before the one asked again, urql drops that one (one is in
              // flight), which depends on when React renders.
              const lines = log.lines.join('\n');
              // An entry for every request the server saw: `network`, `failed` when Graphcache's
              // answer had no data, or `cancelled` when urql let go of it after it went out (the
              // view that read it went away); and no answer from the network without a request.
              const queries = server.requests.filter((request) => request.operation !== 'AddTodoMutation').length;
              const sent = log.filter(
                (entry) => (entry.outcome === 'network' || entry.outcome === 'failed') && entry.kind !== 'mutation',
              );
              expect(sent.length, lines).toBeLessThanOrEqual(queries);
              expect(
                sent.length + log.filter((entry) => entry.outcome === 'cancelled' && entry.kind !== 'mutation').length,
                lines,
              ).toBeGreaterThanOrEqual(queries);
              // Every request the log shows has an outcome once the screen settled: one urql let go
              // of (the view that read it went away) is `cancelled`, whichever operation it went out under.
              expect(log.filter((entry) => entry.kind !== 'mutation' && !entry.outcome).map(lineOf), lines).toEqual([]);
              const again = sent.filter(
                (entry) => entry.reason === 'stale' && (entry.cause as { name: string }).name === 'empty',
              );
              if (cacheName !== 'Graphcache') expect(again.length, lines).toBe(0);
              // Graphcache saw the one let go of answered: whether it loses an answer depends on when.
              else if (abandoned) expect(again.length, lines).toBeLessThanOrEqual(1);
              else if (shape === 'a feed')
                expect(again.map(lineOf), lines).toEqual([
                  expect.stringMatching(/^page Feed_feedPagesQuery \(stale: empty\) after \d+$/),
                ]);
              else if (view.react)
                expect(again.map(lineOf), lines).toEqual(
                  again.length ? [expect.stringMatching(/^query TodosQuery \(stale: empty\) after \d+$/)] : [],
                );
              else
                expect(again.map(lineOf), lines).toEqual([
                  expect.stringMatching(/^query TodosQuery \(stale: empty\) after \d+$/),
                ]);
            } finally {
              log.stop();
              answer.release();
              next.release();
              await added?.catch(() => {});
            }
          });
        }
    }

    // A request sent while a mutation ran and let go of before its answer (the view went
    // away: urql drops the answer) leaves nothing behind: an answer without data much later,
    // no mutation running, is that request's own answer and fails at once.
    for (const [cacheName, exchange] of caches) {
      it(`${cacheName}: a page let go of while a mutation ran is not asked again when it later answers without data`, async () => {
        const server = createServer();
        const answer = gate();
        const next = gate();
        server.hold = ({ operation, variables }) =>
          operation === 'AddTodoMutation' ? answer.promise : variables.after === 't1' ? next.promise : undefined;
        const client = server.client(exchange());
        let feed: Pages<Connection> | undefined;
        function Listed() {
          feed = startPages<Connection>(
            feedQuery,
            (after = null) => [{ first: 1, after }, after],
            (data) => (data as { todoPages: Connection }).todoPages,
            (page) => ((page as Connection).pageInfo.hasNextPage ? (page as Connection).pageInfo.endCursor : null),
          );
          return h(
            'p',
            null,
            `${show(feed.pages.flatMap((page) => page.edges.map((edge) => edge.node)))}${feed.error ? ' !' : ''}`,
          );
        }
        const render = (children: unknown[]) => view.render(strict(app(client, children)));
        const pageTwo = () => server.requests.filter((request) => request.variables.after === 't1').length;
        let added: Promise<unknown> | undefined;
        try {
          render([h(Listed, { key: 'view' }), h(Mutator, { key: 'mutator' })]);
          await until(() => expect(text()).toBe('t1:o'));
          added = seen.mutate(addTodo, 'addTodo', { text: 'new' }, { refetch: false });
          void feed!.loadMore().catch(() => {});
          await until(() => expect(pageTwo()).toBe(1));
          render([h(Mutator, { key: 'mutator' })]);
          await sleep(30);
          answer.release();
          await added;
          next.release();
          await sleep(30);
          // The list as it was: page two is the one let go of again.
          server.todos.shift();
          server.hold = () => undefined;
          render([h(Listed, { key: 'view' }), h(Mutator, { key: 'mutator' })]);
          await until(() => expect(text()).toBe('t1:o'));
          server.empty = (request) => request.variables.after === 't1';
          const log = requestLog(client);
          await feed!.loadMore().catch(() => {});
          await sleep(50);
          log.stop();
          // Page two's requests may be asked again by the feed's own rules (page one changed
          // since the mutation): not as an empty answer of Graphcache's.
          expect(
            log.filter((entry) => entry.reason === 'stale' && entry.cause?.name === 'empty').map(lineOf),
            log.lines.join('\n'),
          ).toEqual([]);
        } finally {
          answer.release();
          next.release();
          await added?.catch(() => {});
        }
      });
    }

    // Graphcache hands a network answer to the newest operation of its key: here the read
    // of the cache by a second reader of the feed that mounts while the request asked again
    // is on its way. The log still gives that request the network's answer.
    it("Graphcache: a reader of a feed that mounts while its request asked again is on its way: the log names that request's answer", async () => {
      const server = createServer();
      const answer = gate();
      const next = gate();
      const again = gate();
      server.hold = ({ operation, variables, after }) =>
        operation === 'AddTodoMutation'
          ? answer.promise
          : variables.first === 2
            ? after === 0
              ? next.promise
              : again.promise
            : undefined;
      const client = server.client(graphcache());
      const render = (count: number, readers = 1) =>
        view.render(
          strict(
            app(client, [
              ...Array.from({ length: readers }, (_, index) => h(Paged, { key: `view${index}`, first: count })),
              h(Mutator, { key: 'mutator' }),
            ]),
          ),
        );
      const log = requestLog(client);
      let added: Promise<unknown> | undefined;
      try {
        render(1);
        await until(() => expect(text()).toBe('t1:o'));
        added = seen.mutate(addTodo, 'addTodo', { text: 'new' }, { refetch: false });
        render(2);
        await until(() =>
          expect(server.requests.some(({ variables, after }) => variables.first === 2 && after === 0)).toBe(true),
        );
        answer.release();
        await added;
        next.release();
        // The empty answer is asked again; while that request is held, a second reader mounts.
        await until(() =>
          expect(server.requests.some(({ variables, after }) => variables.first === 2 && after === 1)).toBe(true),
        );
        const asked = log.find(
          (entry) => entry.reason === 'stale' && (entry.cause as { name: string }).name === 'empty',
        )!;
        client.readQuery(toDocument(feedQuery), { first: 2, after: null }, { requestPolicy: 'cache-only' });
        again.release();
        await until(() => expect(text()).toBe('t6:o t1:o'));
        const pageTwo = log.filter((entry) => entry.variables.first === 2);
        expect(asked.outcome).toBe('network');
        expect(pageTwo.filter((entry) => !entry.outcome).map(lineOf)).toEqual([]);
        // The request that came back empty, and the one asked again.
        expect(pageTwo.filter((entry) => entry.outcome === 'network' || entry.outcome === 'failed').length).toBe(2);
        // What the cache asks again names the entry it repeats: an earlier one of the same request.
        for (const entry of log) {
          for (const [, id] of entry.detail?.matchAll(/asks #(\d+) again/g) ?? []) {
            const repeated = log.find((each) => each.id === Number(id));
            expect(repeated?.id).toBeLessThan(entry.id);
            expect(repeated?.variables).toEqual(entry.variables);
          }
        }
      } finally {
        log.stop();
        answer.release();
        next.release();
        again.release();
        await added?.catch(() => {});
      }
    });
  });

  // Pages that overlap (the list moved between their requests) show each object once,
  // judged on the server's pages: an insert does not make the overlap look like a page
  // asked for with one more item than it shows.
}
