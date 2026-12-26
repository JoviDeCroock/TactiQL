/**
 * On one cache: errors inside the list of the page a parent brought, an insert or a remove that stays in
 * the list it was called for while the caller shows another issue, `keepPrevious` pages under the
 * parent's kept data, and a later page that failed. Run by `suite.ts`, once for each cache.
 */
import { expect } from 'vitest';
import { temporaryId, type Pages } from '../../src/index.ts';
import { overlayCount } from '../../src/optimistic.ts';
import type { Bindings } from '../scenarios.ts';
import { until } from '../scenarios.ts';
import {
  addComment,
  CONNECTION,
  type Connection,
  createServer,
  deleteComment,
  issueQuery,
  pagesQuery,
  query,
  sleep,
} from './server.ts';
import type { NestedSuite } from './suite.ts';

export function calledFor(
  suite: NestedSuite,
  cacheName: NestedSuite['caches'][number][0],
  exchange: NestedSuite['caches'][number][1],
): void {
  const { view, bindings, pathOf, it, h, startQuery, startPages, startMutation, app, seen, Issue, strictApp } = suite;
  for (const [partial, wrapped] of [
    [true, false],
    [false, false],
    [true, true],
    [false, true],
  ] as const) {
    // A page function that returns an object holding the list: the same list's errors.
    it(`a nested feed${partial ? ' with partial' : ''} ${partial ? 'reports' : 'throws'} the errors inside its list of the page its parent brought${wrapped ? ', its page function returning { list }' : ''} (${cacheName})`, async () => {
      const server = createServer();
      server.failNoteFor = '1c1';
      const client = server.client(exchange());
      const connection = CONNECTION.replace('id body', 'id body note');
      // The parent reads another list with the same comment: its error there is not the feed's.
      const parent = query(
        'IssueNotesQuery',
        `query IssueNotesQuery($id: ID!) { issue(id: $id) { __typename id list_k: list(limit: 1, offset: 0) { __typename id note } comments_k: comments(after: null, first: 2) ${connection} } }`,
      );
      const pages = query(
        'IssueNotes_feedPagesQuery',
        `query IssueNotes_feedPagesQuery($id: ID!, $after: String) { node(id: $id) { __typename ... on Issue { id comments_k: comments(after: $after, first: 2) ${connection} } } }`,
        { feed: { path: ['node'], keys: ['id'], type: 'Issue', via: 'node' } },
      );
      const { errorsOf } = bindings as Bindings & {
        errorsOf(target: unknown): readonly { message: string; path?: readonly unknown[] }[];
      };
      let firstPageErrors: ReturnType<typeof errorsOf> = [];
      let queryErrors: ReturnType<typeof errorsOf> = [];
      function Screen() {
        const data = startQuery(parent, { id: '1' }, { partial: true });
        queryErrors = errorsOf(data);
        const feed = startPages(
          pages,
          (after: string | null = null) => [{ after, id: data.issue.id }, after],
          data.issue,
          (source: Record<string, unknown>) => (wrapped ? { list: source.comments_k } : source.comments_k),
          (page: unknown) => {
            const connection = (wrapped ? (page as { list: Connection }).list : page) as Connection;
            return connection.pageInfo.hasNextPage ? connection.pageInfo.endCursor : undefined;
          },
          partial ? { partial: true } : undefined,
        );
        if (partial) firstPageErrors = errorsOf(feed);
        const first = feed.pages[0] as Connection | { list: Connection };
        return h('p', null, ('list' in first ? first.list : first).edges.map(({ node }) => node.body).join(','));
      }
      view.render(strictApp(client, h(Screen, null)));
      if (partial) {
        await until(() => expect(view.text()).toBe('1c1,1c2'));
        expect(queryErrors).toMatchObject([
          { message: 'note resolver failed', path: pathOf(['issue', 'list', 0, 'note']) },
          { message: 'note resolver failed', path: pathOf(['issue', 'comments', 'edges', 0, 'node', 'note']) },
        ]);
        expect(firstPageErrors).toMatchObject([
          { message: 'note resolver failed', path: pathOf(['issue', 'comments', 'edges', 0, 'node', 'note']) },
        ]);
      } else {
        // As a feed's own first page with errors: to the error boundary.
        await until(() =>
          expect(view.text()).toBe(
            `error: IssueNotesQuery failed at ${pathOf(['issue', 'comments', 'edges', 0, 'node', 'note']).join('.')}: note resolver failed`,
          ),
        );
      }
      expect(server.requests.every(({ operation }) => operation === 'IssueNotesQuery')).toBe(true);
    });
  }

  it(`keepPrevious: while another issue loads, the feed keeps the previous issue's pages, stale, never mixed with the new issue's (${cacheName})`, async () => {
    const server = createServer();
    const client = server.client(exchange());
    const { isStale } = bindings as Bindings & { isStale(target: unknown): boolean };
    function Screen({ id }: { id: string }) {
      const data = startQuery(issueQuery, { id }, { keepPrevious: true });
      const feed = startPages(
        pagesQuery,
        (after: string | null = null) => [{ after, id: data.issue.id }, after],
        data.issue,
        (source: Record<string, unknown>) => source.comments_k,
        (page: Connection) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
        { keepPrevious: true },
      );
      seen.feed = feed;
      const ids = (feed.pages as Connection[]).flatMap((page) => page.edges).map((edge) => edge.node.body);
      seen.renders.push(ids);
      return h('p', null, `${ids.join(',')}${feed.hasMore ? ' +' : ''}${isStale(feed) ? ' (stale)' : ''}`);
    }
    view.render(app(client, h(Screen, { id: '1' })));
    await until(() => expect(view.text()).toBe('1c1,1c2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4 +'));
    seen.renders = [];
    server.hold = (operation, variables) => operation === 'IssueQuery' && variables.id === '2';
    try {
      view.render(app(client, h(Screen, { id: '2' })));
      await until(() => expect(server.held).toHaveLength(1));
      await until(() => expect(view.text()).toMatch(/^1c1,1c2,1c3,1c4( \+)? \(stale\)$/));
      await sleep(30);
      // The previous issue's pages stay while the new issue loads, and say so.
      expect(view.text()).toMatch(/^1c1,1c2,1c3,1c4( \+)? \(stale\)$/);
    } finally {
      server.hold = () => false;
      for (const entry of server.held.splice(0)) entry.go();
    }
    await until(() => expect(view.text()).toBe('2c1,2c2 +'));
    for (const ids of seen.renders)
      expect(ids.every((id) => id.startsWith('1c')) || ids.every((id) => id.startsWith('2c'))).toBe(true);
  });

  it(`a later page of the pages operation answered with neither data nor errors is asked once, shows feed.error, and loadMore() asks again (${cacheName})`, async () => {
    const server = createServer();
    let empty = true;
    server.emptyIf = (operation, variables) =>
      empty && operation === 'IssueComments_feedPagesQuery' && variables.after === '1c2';
    const client = server.client(exchange());
    view.render(strictApp(client, h(Issue, { id: '1' })));
    await until(() => expect(view.text()).toBe('1c1,1c2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(seen.feed!.error).toBeDefined());
    await until(() => expect(view.text()).toBe('1c1,1c2 + !'));
    await sleep(30);
    expect(view.text()).toBe('1c1,1c2 + !');
    const pages = () => server.requests.filter(({ operation }) => operation === 'IssueComments_feedPagesQuery').length;
    expect(pages()).toBe(1);
    empty = false;
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4 +'));
    expect(pages()).toBe(2);
  });

  // The list an insert or a remove goes to is the one its feed showed when the mutation
  // was called: the caller showing another issue meanwhile leaves it in the other readers of that list.
  for (const change of ['an insert at the end', 'an insert at the start', 'a remove'] as const) {
    it(`${change} into a nested feed stays in the list it was called for when the caller shows another issue (${cacheName})`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      let mutate!: ReturnType<typeof startMutation>;
      const feeds: Record<string, Pages<Connection>> = {};
      function Reader({ name, id }: { name: string; id: string }) {
        if (name === 'caller') mutate = startMutation();
        const data = startQuery(issueQuery, { id });
        const feed = startPages(
          pagesQuery,
          (after: string | null = null) => [{ after, id: data.issue.id }, after],
          data.issue,
          (source: Record<string, unknown>) => source.comments_k,
          (page: Connection) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
        ) as Pages<Connection>;
        feeds[name] = feed;
        return h(
          'p',
          null,
          `${name}: ${feed.pages
            .flatMap((page) => page.edges)
            .map((edge) => edge.node.body)
            .join(',')}; `,
        );
      }
      const screen = (id: string) =>
        strictApp(client, [
          h(Reader, { key: 'other', name: 'other', id: '1' }),
          h(Reader, { key: 'caller', name: 'caller', id }),
        ]);
      view.render(screen('1'));
      await until(() => expect(view.text()).toBe('other: 1c1,1c2; caller: 1c1,1c2; '));
      for (const name of ['other', 'caller']) {
        await feeds[name]!.loadMore();
        await feeds[name]!.loadMore();
      }
      const all = '1c1,1c2,1c3,1c4,1c5,1c6';
      await until(() => expect(view.text()).toBe(`other: ${all}; caller: ${all}; `));
      server.hold = (operation) => operation === 'AddMutation' || operation === 'DeleteMutation';
      const from = { feed: feeds.caller, type: 'Comment', edge: 'CommentEdge' };
      const changed = (
        change === 'a remove'
          ? mutate(
              deleteComment,
              'deleteComment',
              { id: '1c5' },
              { remove: { from, value: { __typename: 'Comment', id: '1c5' } }, refetch: false },
            )
          : mutate(
              addComment,
              'addComment',
              { issueId: '1', body: 'draft' },
              {
                insert: {
                  into: from,
                  value: { __typename: 'Comment', id: temporaryId(), body: 'draft' },
                  ...(change === 'an insert at the end' ? { at: 'end' } : {}),
                },
                refetch: false,
              },
            )
      ).catch((error: unknown) => error);
      const during =
        change === 'a remove'
          ? '1c1,1c2,1c3,1c4,1c6'
          : change === 'an insert at the end'
            ? `${all},draft`
            : `draft,${all}`;
      try {
        await until(() => expect(view.text()).toBe(`other: ${during}; caller: ${during}; `));
        view.render(screen('2'));
        await until(() => expect(view.text()).toMatch(/caller: 2c1/));
        await until(() => expect(view.text()).toBe(`other: ${during}; caller: 2c1,2c2; `));
        await sleep(30);
        // The other reader still shows the list the mutation was called for, with the change.
        expect(view.text()).toBe(`other: ${during}; caller: 2c1,2c2; `);
      } finally {
        server.hold = () => false;
        for (const entry of server.held.splice(0)) entry.go();
        await changed;
      }
    });
  }

  // What the kept pages show is the server's pages with the overlays pending now. While the
  // parent query keeps its previous data, the nested feed is handed the same object: it is
  // still the feed on screen, and the failed change is taken back as in any feed on screen.
  // These pin that path; a feed's own kept list (`site.previous` in pages.ts, a root feed's
  // new arguments) is pinned in optimistic/feed-pages.ts ('... while new arguments load ...').
  for (const change of ['insert', 'remove'] as const) {
    it(`keepPrevious: an ${change} that fails while another issue loads is taken back in the previous issue's pages, the feed on screen under its parent's kept data (${cacheName})`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      let mutate!: ReturnType<typeof startMutation>;
      function Screen({ id }: { id: string }) {
        mutate = startMutation();
        const data = startQuery(issueQuery, { id }, { keepPrevious: true });
        const feed = startPages(
          pagesQuery,
          (after: string | null = null) => [{ after, id: data.issue.id }, after],
          data.issue,
          (source: Record<string, unknown>) => source.comments_k,
          (page: Connection) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
          { keepPrevious: true },
        );
        seen.feed = feed;
        const ids = (feed.pages as Connection[]).flatMap((page) => page.edges).map((edge) => edge.node.body);
        return h('p', null, ids.join(','));
      }
      view.render(strictApp(client, h(Screen, { id: '1' })));
      await until(() => expect(view.text()).toBe('1c1,1c2'));
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4'));
      server.hold = (operation, variables) =>
        operation === (change === 'insert' ? 'AddMutation' : 'DeleteMutation') ||
        (operation === 'IssueQuery' && variables.id === '2');
      server.failMutations = true;
      const feed = seen.feed;
      const changed = (
        change === 'insert'
          ? mutate(
              addComment,
              'addComment',
              { issueId: '1', body: 'draft' },
              {
                insert: {
                  into: { feed, type: 'Comment', edge: 'CommentEdge' },
                  value: { __typename: 'Comment', id: temporaryId(), body: 'draft' },
                },
              },
            )
          : mutate(deleteComment, 'deleteComment', { id: '1c3' }, { remove: { __typename: 'Comment', id: '1c3' } })
      ).then(
        () => 'resolved',
        () => 'rejected',
      );
      const during = change === 'insert' ? 'draft,1c1,1c2,1c3,1c4' : '1c1,1c2,1c4';
      try {
        await until(() => expect(view.text()).toBe(during));
        view.render(strictApp(client, h(Screen, { id: '2' })));
        await until(() => expect(server.held.map(({ operation }) => operation)).toContain('IssueQuery'));
        await until(() => expect(view.text()).toBe(during));
        await sleep(20);
        expect(view.text()).toBe(during);
        // The mutation fails while the previous issue's pages are on screen.
        server.held.find(({ operation }) => operation !== 'IssueQuery')!.go();
        expect(await changed).toBe('rejected');
        expect(overlayCount(client)).toBe(0);
        await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4'));
      } finally {
        server.hold = () => false;
        for (const entry of server.held.splice(0)) entry.go();
      }
      await until(() => expect(view.text()).toBe('2c1,2c2'));
    });
  }

  for (const partial of [true, false]) {
    it(`a nested feed's later page with a failed field ${partial ? 'shows with partial, and errorsOf lists its errors' : 'is a page that failed'} (${cacheName})`, async () => {
      const server = createServer();
      server.failNoteFor = '1c3';
      const client = server.client(exchange());
      const connection = CONNECTION.replace('id body', 'id body note');
      const parent = query(
        'IssueNotesQuery',
        `query IssueNotesQuery($id: ID!) { issue(id: $id) { __typename id comments_k: comments(after: null, first: 2) ${connection} } }`,
      );
      const pages = query(
        'IssueNotes_feedPagesQuery',
        `query IssueNotes_feedPagesQuery($id: ID!, $after: String) { node(id: $id) { __typename ... on Issue { id comments_k: comments(after: $after, first: 2) ${connection} } } }`,
        { feed: { path: ['node'], keys: ['id'], type: 'Issue', via: 'node' } },
      );
      const { errorsOf } = bindings as Bindings & {
        errorsOf(target: unknown): readonly { message: string; path?: readonly unknown[] }[];
      };
      let errors: ReturnType<typeof errorsOf> = [];
      function Screen() {
        const data = startQuery(parent, { id: '1' });
        const feed = startPages(
          pages,
          (after: string | null = null) => [{ after, id: data.issue.id }, after],
          data.issue,
          (source: Record<string, unknown>) => source.comments_k,
          (page: Connection) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
          partial ? { partial: true } : undefined,
        );
        seen.feed = feed;
        if (partial) errors = errorsOf(feed);
        const ids = (feed.pages as Connection[]).flatMap((page) => page.edges).map((edge) => edge.node.body);
        return h('p', null, `${ids.join(',')}${feed.hasMore ? ' +' : ''}${feed.error ? ' !' : ''}`);
      }
      view.render(app(client, h(Screen, null)));
      await until(() => expect(view.text()).toBe('1c1,1c2 +'));
      await seen.feed!.loadMore();
      if (partial) {
        await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4 +'));
        expect(errors).toMatchObject([
          { message: 'note resolver failed', path: pathOf(['node', 'comments', 'edges', 0, 'node', 'note']) },
        ]);
      } else {
        await until(() => expect(view.text()).toBe('1c1,1c2 + !'));
      }
    });
  }
}
