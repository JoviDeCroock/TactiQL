/**
 * Where a nested feed reads its later pages: pages read from another entity than the source say
 * `refetchFrom` in development, another source entity starts the feed over, and a derived route
 * (`via: 'path'`) reads them by the path the parent's query took, through changes of the parent's
 * variables, patches, refetches, inserts and removes. Run by `suite.ts`.
 */
import { ssrExchange } from '@urql/core';
import { expect } from 'vitest';
import { connect } from '../../src/client.ts';
import { temporaryId, toDocument, type Pages } from '../../src/index.ts';
import { lineOf, requestLog } from '../../src/testing.ts';
import { until } from '../scenarios.ts';
import {
  addComment,
  type Connection,
  createServer,
  currentQuery,
  deleteComment,
  derivedFeed,
  derivedIssue,
  editComment,
  fromQuery,
  pairQuery,
  sleep,
} from './server.ts';
import type { NestedSuite } from './suite.ts';

export function derivedFeeds(suite: NestedSuite): void {
  const { view, asked, pageReason, it, h, startQuery, startPages, startMutation, refetch, app, seen, Issue, caches } =
    suite;
  it('in development, pages read from another entity than the source throw a message naming refetchFrom', async () => {
    const server = createServer();
    server.nodeOf = () => '2';
    const client = server.client();
    view.render(app(client, h(Issue, { id: '1', pages: fromQuery })));
    await until(() => expect(view.text()).toBe('1c1,1c2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toMatch(/^error: /));
    expect(view.text()).toContain(
      'IssueComments_fromPagesQuery read a later page from Issue {"id":"2"} through its refetchFrom',
    );
    expect(view.text()).toContain('Make refetchFrom lead to the Issue the list belongs to');
  });

  it('another source entity starts the feed over from its page one, with no request of the feed', async () => {
    const server = createServer();
    const client = server.client();
    view.render(app(client, h(Issue, { id: '1' })));
    await until(() => expect(view.text()).toBe('1c1,1c2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4 +'));
    server.requests.length = 0;
    view.render(app(client, h(Issue, { id: '2' })));
    await until(() => expect(view.text()).toBe('2c1,2c2 +'));
    await sleep(20);
    expect(server.requests.map((request) => request.operation)).toEqual(['IssueQuery']);
    // Back to the first issue: its pages after the first start over too.
    view.render(app(client, h(Issue, { id: '1' })));
    await until(() => expect(view.text()).toBe('1c1,1c2 +'));
  });

  // Later pages by the path the parent's query took (`via: 'path'`, see routes.ts).
  const derivedFeeds: Record<string, Pages<unknown>> = {};
  function DerivedComments({ issue, label = 'feed' }: { issue: Record<string, unknown>; label?: string }) {
    const feed = startPages(
      derivedFeed,
      // The compiled call computes the feed's own variables; the path's come from the parent's request.
      (after: string | null = null) => [{ after }, after],
      issue,
      (source: Record<string, unknown>) => source.comments_k,
      (page: Connection) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
    );
    seen.feed = feed;
    derivedFeeds[label] = feed;
    const ids = (feed.pages as Connection[]).flatMap((page) => page.edges).map((edge) => edge.node.body);
    seen.renders.push(ids);
    return h('p', null, `${ids.join(',')}${feed.hasMore ? ' +' : ''}${feed.error ? ' !' : ''}`);
  }
  function DerivedIssue({ id }: { id: string }) {
    const data = startQuery(derivedIssue, { id }) as unknown as { issue_k: Record<string, unknown> | null };
    seen.parent = data;
    return data.issue_k && h(DerivedComments, { issue: data.issue_k });
  }
  function Current() {
    const data = startQuery(currentQuery) as unknown as { current: Record<string, unknown> | null };
    seen.parent = data;
    return data.current && h(DerivedComments, { issue: data.current });
  }
  const pagesSent = (server: ReturnType<typeof createServer>) =>
    server.requests
      .filter((request) => request.operation.endsWith('_feedPagesQuery'))
      .map((request) => [request.operation, request.variables]);

  for (const [cacheName, exchange] of caches) {
    it(`${cacheName}: a derived route reads later pages by the parent's path, with the values its request was sent with`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      const log = requestLog(client);
      view.render(app(client, h(DerivedIssue, { id: '1' })));
      await until(() => expect(view.text()).toBe('1c1,1c2 +'));
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4 +'));
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4,1c5,1c6'));
      await sleep(20);
      log.stop();
      expect(server.requests).toEqual([
        { operation: 'DerivedIssueQuery', variables: { id: '1' } },
        { operation: 'DerivedIssue_Comments_feedPagesQuery', variables: { after: '1c2', id_: '1' } },
        { operation: 'DerivedIssue_Comments_feedPagesQuery', variables: { after: '1c4', id_: '1' } },
      ]);
      const lines = log.lines.join('\n');
      const sent = log.filter((entry) => entry.outcome === 'network');
      // Page three follows page two's answer, whose next parameter it was asked with.
      expect(sent.map(lineOf), lines).toEqual([
        'query DerivedIssueQuery (mount)',
        `page DerivedIssue_Comments_feedPagesQuery ${pageReason}`,
        `page DerivedIssue_Comments_feedPagesQuery ${pageReason} after ${sent[1]?.id}`,
      ]);
      expect(
        sent.slice(1).map((entry) => entry.variables),
        lines,
      ).toEqual([
        { after: '1c2', id_: '1' },
        { after: '1c4', id_: '1' },
      ]);
    });

    it(`${cacheName}: two places of a derived feed in one query read their later pages by their own routes`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      function Pair() {
        const data = startQuery(pairQuery, { left: '1', right: '2' }) as unknown as {
          left: Record<string, unknown>;
          right: Record<string, unknown>;
        };
        return h(
          'div',
          null,
          h(DerivedComments, { issue: data.left, label: 'left' }),
          h(DerivedComments, { issue: data.right, label: 'right' }),
        );
      }
      view.render(app(client, h(Pair, null)));
      await until(() => expect(view.text()).toBe('1c1,1c2 +2c1,2c2 +'));
      await derivedFeeds.right!.loadMore();
      await until(() => expect(view.text()).toBe('1c1,1c2 +2c1,2c2,2c3,2c4 +'));
      await derivedFeeds.left!.loadMore();
      await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4 +2c1,2c2,2c3,2c4 +'));
      expect(pagesSent(server)).toEqual([
        ['Pair_2_Comments_feedPagesQuery', { after: '2c2', right: '2' }],
        ['Pair_1_Comments_feedPagesQuery', { after: '1c2', left: '1' }],
      ]);
    });

    it(`${cacheName}: the parent's variables change while page two loads: the old pages are retired and their late answer dropped`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      // The same rows for both issues: the answer would fit the new list too.
      server.issues.get('2')!.comments = server.issues.get('1')!.comments.map((comment) => ({ ...comment }));
      view.render(app(client, h(DerivedIssue, { id: '1' })));
      await until(() => expect(view.text()).toBe('1c1,1c2 +'));
      server.hold = (operation) => operation === 'DerivedIssue_Comments_feedPagesQuery';
      const more = seen.feed!.loadMore();
      await until(() => expect(server.held).toHaveLength(1));
      view.render(app(client, h(DerivedIssue, { id: '2' })));
      await until(() =>
        expect(
          server.requests.some((request) => request.operation === 'DerivedIssueQuery' && request.variables.id === '2'),
        ).toBe(true),
      );
      await until(() => expect(view.text()).toBe('1c1,1c2 +'));
      const sent = server.requests.length;
      server.release();
      server.hold = () => false;
      await sleep(40);
      // Issue 2's feed starts from its own page one and asked for nothing; issue 1's page two is not shown.
      expect(view.text()).toBe('1c1,1c2 +');
      expect(server.requests.slice(sent)).toEqual([]);
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4 +'));
      expect(server.requests.at(-1)).toEqual({
        operation: 'DerivedIssue_Comments_feedPagesQuery',
        variables: { after: '1c2', id_: '2' },
      });
      void more;
    });

    it(`${cacheName}: a derived feed started from data of api.fetch() and of a restored server render reads later pages by its route`, async () => {
      const server = createServer();
      const definition = {
        artifact: asked(derivedIssue),
        arity: 1 as const,
        variables: (id: unknown) => [{ id }, id] as const,
        read: (data: unknown) => data,
      };
      const fetched = (await connect(server.client(exchange())).fetch(definition, '1')) as {
        issue_k: Record<string, unknown>;
      };
      const fetchClient = server.client(exchange());
      view.render(app(fetchClient, h(DerivedComments, { issue: fetched.issue_k })));
      await until(() => expect(view.text()).toBe('1c1,1c2 +'));
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4 +'));
      expect(pagesSent(server)).toEqual([['DerivedIssue_Comments_feedPagesQuery', { after: '1c2', id_: '1' }]]);
      view.unmount();
      // A server render's results, restored in the browser: nothing is sent for page one.
      const rendering = ssrExchange({ isClient: false });
      await server
        .client(exchange(), rendering)
        .query(toDocument(asked(derivedIssue)), { id: '2' })
        .toPromise();
      const client = server.client(exchange(), ssrExchange({ isClient: true, initialState: rendering.extractData() }));
      const sent = server.requests.length;
      view.render(app(client, h(DerivedIssue, { id: '2' })));
      await until(() => expect(view.text()).toBe('2c1,2c2 +'));
      expect(server.requests.length).toBe(sent);
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('2c1,2c2,2c3,2c4 +'));
      expect(server.requests.slice(sent)).toEqual([
        { operation: 'DerivedIssue_Comments_feedPagesQuery', variables: { after: '2c2', id_: '2' } },
      ]);
    });

    it(`${cacheName}: a derived route holds through an optimistic patch of the parent and the cache's rewrite of it before loadMore()`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      let mutate!: ReturnType<typeof startMutation>;
      function Patched() {
        mutate = startMutation();
        return h(DerivedIssue, { id: '1' });
      }
      view.render(app(client, h(Patched, null)));
      await until(() => expect(view.text()).toBe('1c1,1c2 +'));
      // The overlay copies page one's objects while the mutation runs.
      server.hold = (operation) => operation === 'EditMutation';
      const edited = mutate(
        editComment,
        'editComment',
        { id: '1c1', body: 'edited' },
        { optimistic: { id: '1c1', body: 'edited' }, refetch: false },
      );
      await until(() => expect(view.text()).toBe('edited,1c2 +'));
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('edited,1c2,1c3,1c4 +'));
      // Its result: the cache hands the parent out again (Graphcache as new objects).
      server.hold = () => false;
      server.release();
      await edited;
      await until(() => expect(view.text()).toBe('edited,1c2,1c3,1c4 +'));
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('edited,1c2,1c3,1c4,1c5,1c6'));
      expect(pagesSent(server)).toEqual([
        ['DerivedIssue_Comments_feedPagesQuery', { after: '1c2', id_: '1' }],
        ['DerivedIssue_Comments_feedPagesQuery', { after: '1c4', id_: '1' }],
      ]);
    });

    it(`${cacheName}: a relation that moves to another entity keeps the pages with an error until refetch(feed) reads it again`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      view.render(app(client, h(Current, null)));
      await until(() => expect(view.text()).toBe('1c1,1c2 +'));
      server.currentId = '2';
      seen.renders = [];
      await seen.feed!.loadMore();
      // `current` is issue 2 now: its page two is not appended to issue 1's page one. (Graphcache may
      // also write Query.current from the answer, and the parent then shows issue 2 from its page one.)
      await until(() =>
        expect(view.text()).toMatch(cacheName === 'Graphcache' ? /^(1c1,1c2 \+ !|2c1,2c2 \+)$/ : /^1c1,1c2 \+ !$/),
      );
      if (view.text().endsWith('!')) {
        expect(String(seen.feed!.error)).toContain(
          'Current_Comments_feedPagesQuery asked for a later page through the path CurrentQuery took to its Issue, and that path leads to Issue {"id":"2"} now, not to {"id":"1"}',
        );
        // refetch(feed) reads page one through the path too: the list is issue 2's from its start.
        await refetch(seen.feed);
      }
      await until(() => expect(view.text()).toBe('2c1,2c2 +'));
      // Never a list of both issues' pages.
      for (const ids of seen.renders)
        expect(ids.some((id) => id.startsWith('1')) && ids.some((id) => id.startsWith('2'))).toBe(false);
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('2c1,2c2,2c3,2c4 +'));
    });

    it(`${cacheName}: a path that leads to no entity now keeps the pages with an error until the parent's refetch`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      view.render(app(client, h(Current, null)));
      await until(() => expect(view.text()).toBe('1c1,1c2 +'));
      server.currentId = null;
      await seen.feed!.loadMore();
      if (cacheName === 'Graphcache') {
        // Graphcache writes Query.current = null from the answer: the parent has no issue to show.
        await until(() => expect(view.text()).toBe(''));
      } else {
        await until(() => expect(view.text()).toBe('1c1,1c2 + !'));
        expect(String(seen.feed!.error)).toContain('that path leads to no Issue now');
      }
      server.currentId = '1';
      // The parent's refetch reads its entity again: the error is gone, and loadMore() asks for page two.
      await refetch(seen.parent);
      await until(() => expect(view.text()).toBe('1c1,1c2 +'));
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4 +'));
    });

    it(`${cacheName}: refetch(feed) of a derived feed reads every page by its route`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      view.render(app(client, h(DerivedIssue, { id: '1' })));
      await until(() => expect(view.text()).toBe('1c1,1c2 +'));
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4 +'));
      for (const comment of server.issues.get('1')!.comments) comment.body = `${comment.id}!`;
      server.requests.length = 0;
      await refetch(seen.feed);
      await until(() => expect(view.text()).toBe('1c1!,1c2!,1c3!,1c4! +'));
      expect(pagesSent(server)).toEqual([
        ['DerivedIssue_Comments_feedPagesQuery', { after: null, id_: '1' }],
        ['DerivedIssue_Comments_feedPagesQuery', { after: '1c2', id_: '1' }],
      ]);
    });

    it(`${cacheName}: insert into and remove from a derived feed`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      let mutate!: ReturnType<typeof startMutation>;
      function Editing() {
        mutate = startMutation();
        return h(DerivedIssue, { id: '1' });
      }
      view.render(app(client, h(Editing, null)));
      await until(() => expect(view.text()).toBe('1c1,1c2 +'));
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4 +'));
      server.hold = (operation) => operation === 'AddMutation' || operation === 'DeleteMutation';
      const into = { feed: seen.feed, type: 'Comment', edge: 'CommentEdge' };
      const added = mutate(
        addComment,
        'addComment',
        { issueId: '1', body: 'new' },
        { insert: { into, value: { __typename: 'Comment', id: temporaryId(), body: 'new' } }, refetch: false },
      );
      await until(() => expect(view.text()).toBe('new,1c1,1c2,1c3,1c4 +'));
      const removed = mutate(
        deleteComment,
        'deleteComment',
        { id: '1c3' },
        {
          remove: {
            from: { feed: seen.feed, type: 'Comment', edge: 'CommentEdge' },
            value: { __typename: 'Comment', id: '1c3' },
          },
          refetch: false,
        },
      );
      await until(() => expect(view.text()).toBe('new,1c1,1c2,1c4 +'));
      server.hold = () => false;
      for (const entry of server.held.splice(0)) entry.go();
      await Promise.all([added, removed]);
    });

    it(`${cacheName}: a derived feed given an object no query handed out says why it cannot read later pages`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      // Plain data, as a server component's props arrive: the note is on the object the query handed out, not on this one.
      const definition = {
        artifact: asked(derivedIssue),
        arity: 1 as const,
        variables: (id: unknown) => [{ id }, id] as const,
        read: (data: unknown) => data,
      };
      const fetched = (await connect(client).fetch(definition, '1')) as { issue_k: Record<string, unknown> };
      const plain = JSON.parse(JSON.stringify(fetched.issue_k)) as Record<string, unknown>;
      view.render(app(client, h(DerivedComments, { issue: plain })));
      await until(() => expect(view.text()).toBe('1c1,1c2 +'));
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('1c1,1c2 + !'));
      expect(String(seen.feed!.error)).toContain(
        "Comments_feedPagesQuery cannot read later pages: they read the Issue again by the path the parent's query took to it",
      );
      await expect(refetch(seen.feed)).rejects.toThrow('cannot read later pages');
      expect(pagesSent(server)).toEqual([]);
    });
  }
}
