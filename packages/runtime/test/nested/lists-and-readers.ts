/**
 * On one cache: what a nested feed and the other readers of its list show: an insert where the parent has
 * no key fields, pages merged by a `relayPagination()` resolver, an edit in a query, a stand-alone feed
 * and a nested feed at once, a row once when pages overlap, and two readers sharing page requests. Run
 * by `suite.ts`, once for each cache.
 */
import { relayPagination } from '@urql/exchange-graphcache/extras';
import { expect, vi } from 'vitest';
import { normalizedCache as graphcache } from '../../src/graphcache.ts';
import { temporaryId, type Pages } from '../../src/index.ts';
import { overlayCount } from '../../src/optimistic.ts';
import { quiet, until } from '../scenarios.ts';
import {
  addComment,
  type Comment,
  CONNECTION,
  type Connection,
  createServer,
  deleteComment,
  editComment,
  issueQuery,
  listPages,
  pagesQuery,
  query,
  sleep,
} from './server.ts';
import type { NestedSuite } from './suite.ts';

export function listsAndReaders(
  suite: NestedSuite,
  cacheName: NestedSuite['caches'][number][0],
  exchange: NestedSuite['caches'][number][1],
): void {
  const {
    view,
    mirrored,
    it,
    h,
    startQuery,
    startPages,
    startMutation,
    refetch,
    app,
    seen,
    Issue,
    ListIssue,
    consistentRenders,
    strictApp,
  } = suite;
  it(`an insert into a nested feed whose parent has no key fields shows where the parent's query has the list (${cacheName})`, async () => {
    const server = createServer();
    const client = server.client(exchange());
    const parent = query(
      'SectionQuery',
      `query SectionQuery($id: ID!) { section(id: $id) { __typename comments_k: comments(after: null, first: 2) ${CONNECTION} } }`,
    );
    const pages = query(
      'Section_feedPagesQuery',
      `query Section_feedPagesQuery($id: ID!, $after: String) { section(id: $id) { __typename comments_k: comments(after: $after, first: 2) ${CONNECTION} } }`,
      { feed: { path: ['section'], keys: [], type: 'Section', via: 'refetchFrom' } },
    );
    let feed!: Pages<Connection>;
    let mutate!: ReturnType<typeof startMutation>;
    function Screen({ id }: { id: string }) {
      const { section } = startQuery(parent, { id }) as unknown as { section: Record<string, unknown> };
      mutate = startMutation();
      feed = startPages(
        pages,
        (after: string | null = null) => [{ after, id }, after],
        section,
        (source: Record<string, unknown>) => source.comments_k,
        (page: Connection) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
      ) as Pages<Connection>;
      return h(
        'p',
        null,
        feed.pages
          .flatMap(({ edges }) => edges)
          .map(({ node }) => node.body)
          .join(','),
      );
    }
    view.render(strictApp(client, h(Screen, { id: '1' })));
    await until(() => expect(view.text()).toBe('1c1,1c2'));
    await feed.loadMore();
    await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4'));
    server.hold = (operation) => operation === 'AddMutation';
    const added = mutate(
      addComment,
      'addComment',
      { issueId: '1', body: 'draft' },
      {
        insert: {
          into: { feed, type: 'Comment', edge: 'CommentEdge' },
          value: { __typename: 'Comment', id: temporaryId(), body: 'draft' },
        },
        refetch: false,
      },
    );
    try {
      await until(() => expect(server.held).toHaveLength(1));
      await until(() => expect(view.text()).toBe('draft,1c1,1c2,1c3,1c4'), 350);
    } finally {
      server.hold = () => false;
      for (const entry of server.held.splice(0)) entry.go();
      await added;
    }
  });

  it(`warns once in development when pages come back merged by a relayPagination() resolver, not without it (${cacheName})`, async () => {
    const rootPages = query(
      'MergedCommentsPages',
      `query MergedCommentsPages($id: ID!, $after: String) { rootComments(id: $id, first: 2, after: $after) ${CONNECTION} }`,
    );
    const next = (page: Connection) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined);
    for (const merging of cacheName === 'Graphcache' ? [true, false] : [false]) {
      const server = createServer();
      const client = server.client(
        merging
          ? graphcache({ resolvers: { Query: { [mirrored ? 'rootHistory' : 'rootComments']: relayPagination() } } })
          : exchange(),
      );
      let feed!: Pages<Connection>;
      function Root() {
        feed = startPages(
          rootPages,
          (after: string | null = null) => [{ after, id: '1' }, after],
          (data: { rootComments: Connection }) => data.rootComments,
          next,
        ) as Pages<Connection>;
        return h(
          'p',
          null,
          feed.pages
            .flatMap(({ edges }) => edges)
            .map(({ node }) => node.body)
            .join(','),
        );
      }
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        view.render(app(client, h(Root, null)));
        await until(() => expect(view.text()).toBe('1c1,1c2'));
        await feed.loadMore();
        await until(() => expect(feed.loading).toBe(false));
        await new Promise((resolve) => setTimeout(resolve, 50));
        const merged = warn.mock.calls
          .map((call) => String(call[0]))
          .filter((message) => /came back with every item of page 1/.test(message));
        expect(merged).toEqual(
          merging
            ? [
                expect.stringMatching(
                  new RegExp(
                    `^tactiql: page 2 of MergedCommentsPages came back with every item of page 1 at its ${mirrored ? 'end' : 'start'}.*relayPagination\\(\\)`,
                  ),
                ),
              ]
            : [],
        );
      } finally {
        warn.mockRestore();
        view.unmount();
      }
    }
  });

  it(`an edit shows in a query, a stand-alone feed and a nested feed at once, and stays through their refreshes (${cacheName})`, async () => {
    const server = createServer();
    const client = server.client(exchange());
    const list = query('AllComments', 'query AllComments($id: ID!) { allComments(id: $id) { __typename id body } }');
    const rootPages = query(
      'RootCommentsPages',
      `query RootCommentsPages($id: ID!, $after: String) { rootComments(id: $id, first: 2, after: $after) ${CONNECTION} }`,
    );
    const next = (page: Connection) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined);
    let rootFeed!: Pages<Connection>;
    let edit!: ReturnType<typeof startMutation>;
    let plainTarget: unknown;
    const plainIdentities: unknown[] = [];
    const rootRenders: string[] = [];
    function Plain() {
      const data = startQuery(list, { id: '1' }) as unknown as { allComments: Comment[] };
      plainIdentities.push(data.allComments);
      plainTarget = data;
      return h('p', null, `[${data.allComments.map(({ body }) => body).join(',')}]`);
    }
    function Root() {
      rootFeed = startPages(
        rootPages,
        (after: string | null = null) => [{ after, id: '1' }, after],
        (data: { rootComments: Connection }) => data.rootComments,
        next,
      ) as Pages<Connection>;
      const bodies = rootFeed.pages
        .flatMap(({ edges }) => edges)
        .map(({ node }) => node.body)
        .join(',');
      rootRenders.push(bodies);
      return h('p', null, `[${bodies}]`);
    }
    function Mutator() {
      edit = startMutation();
      return null;
    }
    const render = (duplicate: boolean) =>
      view.render(
        strictApp(client, [
          h(Mutator, { key: 'mutator' }),
          h(Plain, { key: 'plain' }),
          h(Root, { key: 'root' }),
          h(Issue, { key: 'issue', id: '1' }),
          duplicate ? h(Plain, { key: 'other' }) : null,
        ]),
      );
    const original = '1c1,1c2,1c3,1c4,1c5,1c6';
    render(false);
    await until(() => expect(view.text()).toBe(`[${original}][1c1,1c2]1c1,1c2 +`));
    await Promise.all([rootFeed.loadMore(), seen.feed!.loadMore()]);
    await until(() => expect(view.text()).toBe(`[${original}][1c1,1c2,1c3,1c4]1c1,1c2,1c3,1c4 +`));
    expect(server.requests).toHaveLength(5);
    const plainBefore = plainIdentities.at(-1);
    render(false);
    await sleep(20);
    expect(plainIdentities.at(-1)).toBe(plainBefore);
    server.hold = (operation) => operation === 'EditMutation';
    const changed = edit(
      editComment,
      'editComment',
      { id: '1c3', body: 'edited' },
      { optimistic: { id: '1c3', body: 'edited' } },
    );
    try {
      await until(() =>
        expect(view.text()).toBe('[1c1,1c2,edited,1c4,1c5,1c6][1c1,1c2,edited,1c4]1c1,1c2,edited,1c4 +'),
      );
      render(true);
      await until(() =>
        expect(view.text()).toBe(
          '[1c1,1c2,edited,1c4,1c5,1c6][1c1,1c2,edited,1c4]1c1,1c2,edited,1c4 +[1c1,1c2,edited,1c4,1c5,1c6]',
        ),
      );
      render(false);
      await until(() =>
        expect(view.text()).toBe('[1c1,1c2,edited,1c4,1c5,1c6][1c1,1c2,edited,1c4]1c1,1c2,edited,1c4 +'),
      );
      rootRenders.length = 0;
    } finally {
      server.hold = () => false;
      for (const entry of server.held.splice(0)) entry.go();
      await changed;
    }
    await refetch(plainTarget);
    await Promise.all([refetch(rootFeed), refetch(seen.feed)]);
    await until(() => expect(overlayCount(client)).toBe(0));
    await until(() => expect(view.text()).toBe('[1c1,1c2,edited,1c4,1c5,1c6][1c1,1c2,edited,1c4]1c1,1c2,edited,1c4 +'));
    expect(rootRenders.filter((bodies) => bodies.includes('1c3'))).toEqual([]);
  });

  // `remove: { from: feed, value }` hides the objects from that feed only, while the mutation
  // runs: the other lists that show them (a query, another feed) keep them; a failure takes it back.
  for (const target of ['nested', 'root'] as const) {
    it(`remove from a ${target} feed hides the objects there only, pending, and a failure takes it back (${cacheName})`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      const list = query('AllComments', 'query AllComments($id: ID!) { allComments(id: $id) { __typename id body } }');
      const rootPages = query(
        'RootCommentsPages',
        `query RootCommentsPages($id: ID!, $after: String) { rootComments(id: $id, first: 2, after: $after) ${CONNECTION} }`,
      );
      const next = (page: Connection) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined);
      let rootFeed!: Pages<Connection>;
      let mutate!: ReturnType<typeof startMutation>;
      function Plain() {
        const data = startQuery(list, { id: '1' }) as unknown as { allComments: Comment[] };
        return h('p', null, `[${data.allComments.map(({ body }) => body).join(',')}]`);
      }
      function Root() {
        rootFeed = startPages(
          rootPages,
          (after: string | null = null) => [{ after, id: '1' }, after],
          (data: { rootComments: Connection }) => data.rootComments,
          next,
        ) as Pages<Connection>;
        return h(
          'p',
          null,
          `[${rootFeed.pages
            .flatMap(({ edges }) => edges)
            .map(({ node }) => node.body)
            .join(',')}]`,
        );
      }
      function Mutator() {
        mutate = startMutation();
        return null;
      }
      view.render(
        app(client, [
          h(Mutator, { key: 'mutator' }),
          h(Plain, { key: 'plain' }),
          h(Root, { key: 'root' }),
          h(Issue, { key: 'issue', id: '1' }),
        ]),
      );
      const all = '[1c1,1c2,1c3,1c4,1c5,1c6]';
      await until(() => expect(view.text()).toBe(`${all}[1c1,1c2]1c1,1c2 +`));
      await Promise.all([rootFeed.loadMore(), seen.feed!.loadMore()]);
      await until(() => expect(view.text()).toBe(`${all}[1c1,1c2,1c3,1c4]1c1,1c2,1c3,1c4 +`));
      // As the compiler writes `remove: { from: feed, value: [first, third] }`.
      const from = { feed: target === 'nested' ? seen.feed : rootFeed, type: 'Comment', edge: 'CommentEdge' };
      const value = [
        { __typename: 'Comment', id: '1c1' },
        { __typename: 'Comment', id: '1c3' },
      ];
      const removed = target === 'nested' ? `${all}[1c1,1c2,1c3,1c4]1c2,1c4 +` : `${all}[1c2,1c4]1c1,1c2,1c3,1c4 +`;
      server.hold = (operation) => operation === 'DeleteMutation';
      server.failMutations = true;
      const failing = mutate(deleteComment, 'deleteComment', { id: '1c1' }, { remove: { from, value } }).then(
        () => 'resolved',
        () => 'rejected',
      );
      await until(() => expect(view.text()).toBe(removed));
      server.hold = () => false;
      server.release();
      expect(await failing).toBe('rejected');
      await until(() => expect(view.text()).toBe(`${all}[1c1,1c2,1c3,1c4]1c1,1c2,1c3,1c4 +`));
      await until(() => expect(overlayCount(client)).toBe(0));
      // Again, and it succeeds: the feed asks for its pages again and shows it gone; the other lists show
      // what they had (a scalar result names no type to refetch), until they are refreshed.
      server.failMutations = false;
      server.hold = (operation) => operation === 'DeleteMutation';
      const succeeding = mutate(
        deleteComment,
        'deleteComment',
        { id: '1c1' },
        { remove: { from, value: value.slice(0, 1) } },
      );
      const pending =
        target === 'nested' ? `${all}[1c1,1c2,1c3,1c4]1c2,1c3,1c4 +` : `${all}[1c2,1c3,1c4]1c1,1c2,1c3,1c4 +`;
      await until(() => expect(view.text()).toBe(pending));
      server.hold = () => false;
      server.release();
      await succeeding;
      await until(() =>
        expect(view.text()).toBe(
          target === 'nested' ? `${all}[1c1,1c2,1c3,1c4]1c2,1c3,1c4,1c5 +` : `${all}[1c2,1c3,1c4,1c5]1c1,1c2,1c3,1c4 +`,
        ),
      );
      await until(() => expect(overlayCount(client)).toBe(0));
    });
  }

  it(`a nested offset feed shows a row once when the server adds one between its pages (${cacheName})`, async () => {
    const server = createServer();
    const client = server.client(exchange());
    view.render(strictApp(client, h(ListIssue, { id: '1' })));
    await until(() => expect(view.text()).toBe('1c1,1c2 +'));
    server.issues.get('1')!.comments.unshift({ id: '1c0', body: '1c0' });
    seen.renders = [];
    seen.stale = [];
    // Offsets 2-3 bring 1c2 again: it shows once, where page one has it.
    await seen.feed!.loadMore();
    // Pages that overlap are of different lists: the feed asks for its pages again, once, and shows what they make now.
    await until(() => expect(view.text()).toBe('1c0,1c1,1c2,1c3 +'));
    // Stale while it does.
    const shown = seen.renders.map((ids, index) => `${ids.join(',')}${seen.stale![index] ? ' (stale)' : ''}`);
    expect([...new Set(shown)].filter((ids) => ids !== '1c1,1c2')).toEqual(['1c1,1c2,1c3 (stale)', '1c0,1c1,1c2,1c3']);
    seen.stale = undefined;
    consistentRenders(['1c1', '1c2', '1c3'], ['1c0', '1c1', '1c2', '1c3']);
    const offsets = server.requests
      .filter(({ operation }) => operation === listPages.name)
      .map(({ variables }) => variables.offset);
    expect(offsets).toEqual([2, 0, 2]);
  });

  it(`a feed whose pages still overlap after it asked for them again shows each row once and asks no more (${cacheName})`, async () => {
    const server = createServer();
    const client = server.client(exchange());
    view.render(strictApp(client, h(ListIssue, { id: '1' })));
    await until(() => expect(view.text()).toBe('1c1,1c2 +'));
    // Every request of the pages operation finds one more comment ahead of the list.
    let added = 0;
    server.arrived = (operation) => {
      if (operation === listPages.name)
        server.issues.get('1')!.comments.unshift({ id: `1n${++added}`, body: `1n${added}` });
    };
    seen.renders = [];
    await seen.feed!.loadMore();
    await until(() => expect(server.requests.filter(({ operation }) => operation === listPages.name)).toHaveLength(3));
    await quiet();
    const ids = (seen.feed!.pages as Comment[][]).flat().map(({ id }) => id);
    expect(ids).toEqual([...new Set(ids)]);
    for (const shown of seen.renders) expect(new Set(shown).size).toBe(shown.length);
    // The pages after loadMore, and the one refresh of both: no more.
    expect(server.requests.filter(({ operation }) => operation === listPages.name)).toHaveLength(3);
  });

  it(`two readers of a nested feed share its page requests, and one unmounting leaves the other as it is (${cacheName})`, async () => {
    const server = createServer();
    const client = server.client(exchange());
    const feeds = new Map<string, Pages<Connection>>();
    let edit!: ReturnType<typeof startMutation>;
    function Reader({ issue, label }: { issue: Record<string, unknown>; label: string }) {
      const feed = startPages(
        pagesQuery,
        (after: string | null = null) => [{ after, id: issue.id }, after],
        issue,
        (source: Record<string, unknown>) => source.comments_k,
        (page: Connection) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
      ) as Pages<Connection>;
      feeds.set(label, feed);
      return h('p', null, `[${feed.pages.flatMap(({ edges }) => edges.map(({ node }) => node.body)).join(',')}]`);
    }
    function Parent({ second }: { second: boolean }) {
      const data = startQuery(issueQuery, { id: '1' }, { keepPrevious: true });
      edit = startMutation();
      return [
        h(Reader, { issue: data.issue, label: 'a', key: 'a' }),
        second ? h(Reader, { issue: data.issue, label: 'b', key: 'b' }) : null,
      ];
    }
    view.render(strictApp(client, h(Parent, { second: true })));
    await until(() => expect(view.text()).toBe('[1c1,1c2][1c1,1c2]'));
    await Promise.all([feeds.get('a')!.loadMore(), feeds.get('b')!.loadMore()]);
    await until(() => expect(view.text()).toBe('[1c1,1c2,1c3,1c4][1c1,1c2,1c3,1c4]'));
    expect(server.requests.map(({ operation }) => operation)).toEqual(['IssueQuery', pagesQuery.name]);
    const settled = feeds.get('a')!;
    view.render(strictApp(client, h(Parent, { second: false })));
    await until(() => expect(view.text()).toBe('[1c1,1c2,1c3,1c4]'));
    expect(feeds.get('a')!.pages).toBe(settled.pages);
    server.hold = (operation) => operation === 'EditMutation';
    const edited = edit(
      editComment,
      'editComment',
      { id: '1c3', body: 'new body' },
      { optimistic: { id: '1c3', body: 'new body' } },
    );
    try {
      await until(() => expect(view.text()).toBe('[1c1,1c2,new body,1c4]'));
    } finally {
      server.hold = () => false;
      for (const entry of server.held.splice(0)) entry.go();
      await edited;
    }
    await until(() => expect(view.text()).toBe('[1c1,1c2,new body,1c4]'));
  });

  it(`an insert stays in the list of the issue it was made for while the feed shows another issue (${cacheName})`, async () => {
    const server = createServer();
    const client = server.client(exchange());
    let mutate!: ReturnType<typeof startMutation>;
    function Screen({ id }: { id: string }) {
      mutate = startMutation();
      return h(Issue, { id });
    }
    view.render(strictApp(client, h(Screen, { id: '1' })));
    await until(() => expect(view.text()).toBe('1c1,1c2 +'));
    server.hold = (operation) => operation === 'AddMutation';
    const added = mutate(
      addComment,
      'addComment',
      { issueId: '1', body: 'draft for issue one' },
      {
        insert: {
          into: { feed: seen.feed, type: 'Comment', edge: 'CommentEdge' },
          value: { __typename: 'Comment', id: temporaryId(), body: 'draft for issue one' },
        },
        refetch: false,
      },
    );
    try {
      await until(() => expect(view.text()).toBe('draft for issue one,1c1,1c2 +'));
      seen.renders = [];
      view.render(strictApp(client, h(Screen, { id: '2' })));
      await until(() => expect(view.text()).toContain('2c1,2c2 +'));
      await sleep(50);
      expect(seen.renders.filter((items) => items.includes('2c1') && items.includes('draft for issue one'))).toEqual(
        [],
      );
      // Back to issue one while the create is still running: its draft is there again.
      view.render(strictApp(client, h(Screen, { id: '1' })));
      await until(() => expect(view.text()).toBe('draft for issue one,1c1,1c2 +'));
    } finally {
      server.hold = () => false;
      for (const entry of server.held.splice(0)) entry.go();
      await added;
    }
  });
}
