/**
 * On one cache: page one comes with the parent's request and later pages through `node(id:)`; a parent
 * refresh and what it asks again (the pages after an insert or a removal, the reasons in the request log,
 * a refetch that changes only fields), and optimistic edits during it. Run by `suite.ts`, once for each
 * cache.
 */
import { expect } from 'vitest';
import { connect } from '../../src/client.ts';
import { temporaryId, type OperationArtifact } from '../../src/index.ts';
import { overlayCount } from '../../src/optimistic.ts';
import { lineOf, requestLog } from '../../src/testing.ts';
import { quiet, until } from '../scenarios.ts';
import {
  addComment,
  type Comment,
  type Connection,
  createServer,
  deleteComment,
  editComment,
  issueQuery,
  sleep,
  withListQuery,
} from './server.ts';
import type { NestedSuite } from './suite.ts';

export function parentRefreshes(
  suite: NestedSuite,
  cacheName: NestedSuite['caches'][number][0],
  exchange: NestedSuite['caches'][number][1],
): void {
  const {
    view,
    bindings,
    mirrored,
    asked,
    it,
    h,
    startQuery,
    startMutation,
    refetch,
    app,
    seen,
    Comments,
    Issue,
    ListIssue,
    consistentRenders,
    strictApp,
  } = suite;
  it(`${cacheName}: page one comes with the parent's request; loadMore asks for one page through node(id:)`, async () => {
    const server = createServer();
    const client = server.client(exchange());
    seen.renders = [];
    view.render(app(client, h(Issue, { id: '1' })));
    await until(() => expect(view.text()).toBe('1c1,1c2 +'));
    expect(server.requests.map((request) => request.operation)).toEqual(['IssueQuery']);
    const before = suite.fallbacks;
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4 +'));
    expect(server.requests.slice(1)).toEqual([
      { operation: 'IssueComments_feedPagesQuery', variables: { after: '1c2', id: '1' } },
    ]);
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4,1c5,1c6'));
    expect(server.requests).toHaveLength(3);
    expect(suite.fallbacks).toBe(before);
  });

  it(`${cacheName}: a parent preloaded with connect(client) mounts with page one and sends nothing`, async () => {
    const server = createServer();
    const client = server.client(exchange());
    const definition = {
      artifact: asked(issueQuery),
      arity: 1 as const,
      variables: (id: unknown) => [{ id }, id] as const,
      read: (data: unknown) => data,
    };
    await connect(client).preload(definition, '1');
    expect(server.requests).toHaveLength(1);
    function Preloaded() {
      const data = (bindings.startQuery as (definition: unknown, arg: unknown) => { issue: Record<string, unknown> })(
        definition,
        '1',
      );
      return h(Comments, { issue: data.issue });
    }
    view.render(app(client, h(Preloaded, null)));
    await until(() => expect(view.text()).toBe('1c1,1c2 +'));
    await sleep(20);
    expect(server.requests).toHaveLength(1);
  });

  for (const order of ['parent first', 'page two first'] as const) {
    it(`${cacheName}: a parent refresh after an insertion while page two loads, answered ${order}: no item twice or missing`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      seen.renders = [];
      view.render(app(client, h(Issue, { id: '1' })));
      await until(() => expect(view.text()).toBe('1c1,1c2 +'));
      server.hold = (operation) => operation === 'IssueComments_feedPagesQuery';
      const more = seen.feed!.loadMore();
      await until(() => expect(server.held).toHaveLength(1));
      // A comment lands at the start: the items of page one move across the boundary.
      server.issues.get('1')!.comments.unshift({ id: '1c0', body: '1c0' });
      server.hold = (operation) => operation === 'IssueComments_feedPagesQuery' || operation === 'IssueQuery';
      const refreshed = refetch(seen.parent);
      await until(() => expect(server.held).toHaveLength(2));
      if (order === 'parent first') {
        server.release('IssueQuery');
        await refreshed;
        await until(() => expect(view.text()).toMatch(/^1c1,1c2 \+|^1c0,1c1 \+/));
        await sleep(20);
        // The old page two waits behind the newer page one: the list on screen is the old page one alone.
        expect(view.text()).toMatch(/^1c1,1c2 \+|^1c0,1c1 \+/);
        server.release('IssueComments_feedPagesQuery');
      } else {
        server.release('IssueComments_feedPagesQuery');
        await sleep(20);
        server.release('IssueQuery');
        await refreshed;
      }
      server.hold = () => false;
      for (const entry of server.held.splice(0)) entry.go();
      await more;
      await until(() => expect(view.text()).toBe('1c0,1c1,1c2,1c3 +'));
      consistentRenders(['1c1', '1c2', '1c3', '1c4'], ['1c0', '1c1', '1c2', '1c3']);
    });
  }

  it(`${cacheName}: an offset list whose next parameter stays the same asks for page two again after a parent refresh`, async () => {
    const server = createServer();
    const client = server.client(exchange());
    seen.renders = [];
    view.render(app(client, h(ListIssue, { id: '1' })));
    await until(() => expect(view.text()).toBe('1c1,1c2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4 +'));
    server.issues.get('1')!.comments.unshift({ id: '1c0', body: '1c0' });
    server.hold = (operation) => operation === 'IssueList_feedPagesQuery';
    seen.renders = [];
    await refetch(seen.parent);
    await until(() => expect(server.held).toHaveLength(1));
    await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4 +'));
    await sleep(20);
    // Page one is newer than page two: the old list stays whole until page two is in again.
    expect(view.text()).toBe('1c1,1c2,1c3,1c4 +');
    server.hold = () => false;
    server.release();
    await until(() => expect(view.text()).toBe('1c0,1c1,1c2,1c3 +'));
    consistentRenders(['1c1', '1c2', '1c3', '1c4'], ['1c0', '1c1', '1c2', '1c3']);
  });

  it(`${cacheName}: page two failing after a parent refresh keeps the list and sets error; loadMore asks again`, async () => {
    const server = createServer();
    const client = server.client(exchange());
    seen.renders = [];
    view.render(app(client, h(ListIssue, { id: '1' })));
    await until(() => expect(view.text()).toBe('1c1,1c2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4 +'));
    server.issues.get('1')!.comments.unshift({ id: '1c0', body: '1c0' });
    server.hold = (operation) => operation === 'IssueList_feedPagesQuery';
    await refetch(seen.parent);
    await until(() => expect(server.held).toHaveLength(1));
    server.hold = () => false;
    server.fail = 1;
    server.release();
    await until(() => expect(seen.feed!.error).toBeDefined());
    expect(view.text()).toBe('1c1,1c2,1c3,1c4 +');
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('1c0,1c1,1c2,1c3 +'));
  });

  it(`${cacheName}: refetch(feed) reads page one through node(id:) and races a parent refresh`, async () => {
    const server = createServer();
    const client = server.client(exchange());
    seen.renders = [];
    view.render(app(client, h(Issue, { id: '1' })));
    await until(() => expect(view.text()).toBe('1c1,1c2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4 +'));
    for (const comment of server.issues.get('1')!.comments) comment.body = `${comment.id}!`;
    server.requests.length = 0;
    await refetch(seen.feed);
    await until(() => expect(view.text()).toBe('1c1!,1c2!,1c3!,1c4! +'));
    expect(server.requests.map((request) => [request.operation, request.variables.after])).toEqual([
      ['IssueComments_feedPagesQuery', null],
      ['IssueComments_feedPagesQuery', '1c2'],
    ]);
    // A refetch of the feed and of the parent at once: whichever page one is newer wins, and the list is whole.
    server.issues.get('1')!.comments.unshift({ id: '1c0', body: '1c0!' });
    seen.renders = [];
    await Promise.all([refetch(seen.feed), refetch(seen.parent)]);
    await until(() => expect(view.text()).toBe('1c0!,1c1!,1c2!,1c3! +'));
    consistentRenders(['1c1!', '1c2!', '1c3!', '1c4!'], ['1c0!', '1c1!', '1c2!', '1c3!']);
  });

  it(`${cacheName}: a feed mounted after an optimistic edit of its types does not ask for page one again`, async () => {
    const server = createServer();
    const client = server.client(exchange());
    let edit!: (id: string, body: string) => Promise<unknown>;
    function Editor() {
      const mutation = startMutation();
      edit = (id, body) => mutation(editComment, 'editComment', { id, body }, { optimistic: { id, body } });
      return null;
    }
    view.render(app(client, h(Editor, null)));
    await until(() => expect(edit).toBeTypeOf('function'));
    await edit('2c1', 'edited');
    const sent = server.requests.length;
    // Page one is the parent's: its staleness is the parent query's to deal with.
    view.render(app(client, [h(Issue, { id: '1', key: 'issue' }), h(Editor, { key: 'editor' })]));
    await until(() => expect(view.text()).toBe('1c1,1c2 +'));
    await sleep(30);
    expect(server.requests.slice(sent).filter((request) => request.operation !== 'IssueQuery')).toEqual([]);
  });

  it(`${cacheName}: insert into the feed shows at its start in page one, not in another list of the parent; remove hides an item of page two`, async () => {
    const server = createServer();
    const client = server.client(exchange());
    let mutate!: (artifact: OperationArtifact, field: string, variables: object, options?: object) => Promise<unknown>;
    let other: string[] = [];
    function Parent() {
      const data = startQuery(withListQuery, { id: '1' });
      other = (data.issue.list_k as Comment[]).map((comment) => comment.body);
      const mutation = startMutation();
      mutate = mutation;
      return h(Comments, { issue: data.issue });
    }
    view.render(app(client, h(Parent, null)));
    await until(() => expect(view.text()).toBe('1c1,1c2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4 +'));
    server.hold = (operation) => operation === 'AddMutation' || operation === 'DeleteMutation';
    const into = { feed: seen.feed, type: 'Comment', edge: 'CommentEdge' };
    const added = mutate(
      addComment,
      'addComment',
      { issueId: '1', body: 'new' },
      { insert: { into, value: { __typename: 'Comment', id: temporaryId(), body: 'new' } } },
    );
    await until(() => expect(view.text()).toBe('new,1c1,1c2,1c3,1c4 +'));
    // The parent's other list, read as it is (in list order: the mirrored list's other way round).
    expect(other).toEqual(mirrored ? ['1c2', '1c1'] : ['1c1', '1c2']);
    const removed = mutate(
      deleteComment,
      'deleteComment',
      { id: '1c3' },
      { remove: { __typename: 'Comment', id: '1c3' } },
    );
    await until(() => expect(view.text()).toBe('new,1c1,1c2,1c4 +'));
    server.hold = () => false;
    for (const entry of server.held.splice(0)) entry.go();
    await Promise.all([added, removed]);
    await sleep(50);
    // What the server says now: the new comment first, 1c3 gone; no item twice.
    // The server's comment took the temporary one's place (page one came with the parent's
    // refetch, which let the insert go); 1c3 is gone; no render showed an item twice.
    // The text reads the same before and after that, so it is the ids that are waited for.
    const ids = () => (seen.feed!.pages as Connection[]).flatMap((page) => page.edges).map((edge) => edge.node.id);
    await until(() => expect(ids()).toEqual(['1c7', '1c1', '1c2', '1c4']));
    expect(view.text()).toBe('new,1c1,1c2,1c4 +');
    for (const shown of seen.renders) expect(new Set(shown).size).toBe(shown.length);
  });

  // Where the insert puts the row, where the server puts it, and the pages asked after the parent's query (held
  // meanwhile: nothing asks a page with the cursor the old page one gave). With the row elsewhere page one comes
  // back with the same members, and the pages after it are asked all the same. Graphcache reads the pages before
  // the last again itself after a new comment (it lets go of what it holds of the type); the insert does not.
  // A `{ previous }` feed's start is the mirrored list's end, an append the feed shows from the result (see pagination).
  const orders = [
    ['start', 'start', ['after 1c1'], 'new,1c1,1c2,1c3 +'],
    ['end', 'end', cacheName === 'Graphcache' ? ['after 1c2', 'after 1c4'] : ['after 1c4'], '1c1,1c2,1c3,1c4,1c5,new'],
    ['start', 'end', ['after 1c2', 'after 1c4'], '1c1,1c2,1c3,1c4,1c5,new'],
  ] as const;
  for (const [at, serverAt, pages, shown] of mirrored ? [] : orders) {
    it(`${cacheName}: an insert at the ${at} of a nested feed${serverAt !== at ? `, put at the ${serverAt} by the server,` : ''} asks the page it went into, then each page after it once, with the cursor of the page before it`, async () => {
      const server = createServer();
      server.addAt = serverAt;
      // Five comments: the last page has room for one more.
      server.issues.get('1')!.comments.pop();
      const client = server.client(exchange());
      let mutate!: (
        artifact: OperationArtifact,
        field: string,
        variables: object,
        options?: object,
      ) => Promise<unknown>;
      function Screen() {
        mutate = startMutation();
        return h(Issue, { id: '1' });
      }
      view.render(app(client, h(Screen, null)));
      await until(() => expect(view.text()).toBe('1c1,1c2 +'));
      await seen.feed!.loadMore();
      if (serverAt === 'end') await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe(serverAt === 'end' ? '1c1,1c2,1c3,1c4,1c5' : '1c1,1c2,1c3,1c4 +'));
      const sent = server.requests.length;
      server.hold = (operation) => operation === 'IssueQuery';
      await mutate(
        addComment,
        'addComment',
        { issueId: '1', body: 'new' },
        {
          insert: {
            into: { feed: seen.feed, type: 'Comment', edge: 'CommentEdge' },
            value: { __typename: 'Comment', id: temporaryId(), body: 'new' },
            ...(at === 'end' ? { at: 'end' } : {}),
          },
        },
      );
      const asked = () =>
        server.requests
          .slice(sent)
          .map(({ operation, variables }) =>
            operation === 'IssueComments_feedPagesQuery' ? `after ${variables.after}` : operation,
          );
      await sleep(40);
      expect(asked()).toEqual(['AddMutation', 'IssueQuery', ...(at === 'end' ? pages : [])]);
      server.hold = () => false;
      for (const entry of server.held.splice(0)) entry.go();
      await until(() => expect(view.text()).toBe(shown));
      await until(() => expect(overlayCount(client)).toBe(0), 1500);
      await sleep(40);
      expect(asked()).toEqual(['AddMutation', 'IssueQuery', ...pages]);
    });
  }

  for (const [where, id] of [
    ['page one', '1c1'],
    ['page two', '1c3'],
    ['the last page', '1c5'],
  ] as const) {
    for (const [refetchOption, strict] of [
      [undefined, true],
      [false, true],
      [undefined, false],
    ] as const) {
      if (!strict && !view.StrictMode) continue; // The first row already ran it.
      it(`${cacheName}: an item removed from ${where} of a nested feed${refetchOption === false ? ' (refetch: false)' : ''}${strict ? '' : ' outside StrictMode'} never shows again`, async () => {
        const server = createServer();
        const client = server.client(exchange());
        let mutate!: (
          artifact: OperationArtifact,
          field: string,
          variables: object,
          options?: object,
        ) => Promise<unknown>;
        function Screen() {
          mutate = startMutation();
          return h(Issue, { id: '1' });
        }
        view.render(strict ? strictApp(client, h(Screen, null)) : app(client, h(Screen, null)));
        await until(() => expect(view.text()).toBe('1c1,1c2 +'));
        await seen.feed!.loadMore();
        await seen.feed!.loadMore();
        await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4,1c5,1c6'));
        seen.renders = [];
        server.hold = (operation) => operation === 'DeleteMutation';
        const removed = mutate(
          deleteComment,
          'deleteComment',
          { id },
          { remove: { __typename: 'Comment', id }, ...(refetchOption === false ? { refetch: false } : {}) },
        );
        const rest = ['1c1', '1c2', '1c3', '1c4', '1c5', '1c6'].filter((other) => other !== id);
        await until(() => expect(view.text()).toBe(rest.join(',')));
        server.hold = () => false;
        for (const entry of server.held.splice(0)) entry.go();
        await removed;
        // Kept until the lists have data from after it: with refetch: false nothing asks for that.
        if (refetchOption === false) await quiet();
        else await until(() => expect(overlayCount(client)).toBe(0), 1500);
        await sleep(30);
        // Every list rendered after the remove: without it.
        expect(seen.renders.filter((ids) => ids.includes(id))).toEqual([]);
        expect(view.text()).toBe(rest.join(','));
      });
    }
  }

  // Why did it fetch? The chains of the app port (edit a draft, approve one, with later pages loaded).
  // `late`: the refetch of page two is still on its way when page one's answer moves page
  // two (it starts after 1c3 now): urql lets go of it and drops its answer, and the server
  // saw it.
  for (const [action, late] of [
    ['edit', false],
    ['approve', false],
    ['approve', true],
  ] as const) {
    it(`${cacheName}: the request log tells why each request of ${action === 'edit' ? 'an edit' : 'an approval'} was sent${late ? ', page two answered after page one moved it' : ''}`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      let mutate!: ReturnType<typeof startMutation>;
      function Mutator() {
        mutate = startMutation();
        return null;
      }
      view.render(app(client, [h(Mutator, { key: 'mutator' }), h(Issue, { key: 'issue', id: '1' })]));
      await until(() => expect(view.text()).toBe('1c1,1c2 +'));
      await seen.feed!.loadMore();
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4,1c5,1c6'));
      await sleep(20);
      const log = requestLog(client);
      const sentBefore = server.requests.length;
      // Forced: page two's consistency request answers after the screen shows the remove (a slow server).
      if (action === 'approve' && !late)
        server.hold = (operation, variables) =>
          operation === 'IssueComments_feedPagesQuery' && variables.after === '1c3';
      if (late) {
        server.hold = (operation, variables) =>
          operation === 'IssueComments_feedPagesQuery' && variables.after === '1c2';
        void until(
          () =>
            expect(
              server.requests.some(
                (request) => request.operation === 'IssueComments_feedPagesQuery' && request.variables.after === '1c3',
              ),
            ).toBe(true),
          1500,
        ).then(() => {
          server.hold = () => false;
          for (const entry of server.held.splice(0)) entry.go();
        });
      }
      if (action === 'edit')
        await mutate(
          editComment,
          'editComment',
          { id: '1c3', body: 'edited' },
          { optimistic: { id: '1c3', body: 'edited' } },
        );
      else
        await mutate(
          deleteComment,
          'deleteComment',
          { id: '1c1' },
          {
            remove: {
              from: { feed: seen.feed, type: 'Comment', edge: 'CommentEdge' },
              value: { __typename: 'Comment', id: '1c1' },
            },
            refetch: ['Comment'],
          },
        );
      await until(() =>
        expect(view.text()).toBe(action === 'edit' ? '1c1,1c2,edited,1c4,1c5,1c6' : '1c2,1c3,1c4,1c5,1c6'),
      );
      // What reached the server, and why: the entries the network answered (a cache may answer others).
      const sent = () => log.filter((entry) => entry.outcome === 'network');
      if (action === 'approve' && !late) {
        await until(() => expect(server.held).toHaveLength(1));
        server.hold = () => false;
        server.release();
      }
      // Late, which answers came first differs: the requests the consistency ones follow are read off the log, and checked below.
      const followed = () =>
        late
          ? sent()
              .filter((entry) => entry.reason === 'consistency')
              .map((entry) => entry.after)
          : cacheName === 'Graphcache'
            ? [8, 11]
            : [4, 5];
      const expectedOf = ([one, two] = followed()) =>
        action === 'edit'
          ? [
              'mutation editComment (call)',
              // The document cache asks again for every list of the type the mutation returned; Graphcache patches the comment.
              ...(cacheName === 'Graphcache'
                ? []
                : [
                    'query IssueQuery (mutation: editComment) after 1',
                    'page IssueComments_feedPagesQuery (mutation: editComment) after 1',
                    'page IssueComments_feedPagesQuery (mutation: editComment) after 1',
                  ]),
            ]
          : [
              'mutation deleteComment (call)',
              // refetch: ['Comment'] asks again for the views showing comments: pages two and three, and the issue (page one).
              'page IssueComments_feedPagesQuery (mutation: deleteComment) after 1',
              'page IssueComments_feedPagesQuery (mutation: deleteComment) after 1',
              'query IssueQuery (mutation: deleteComment) after 1',
              // Page one lost 1c1, so it ends at 1c3: page two is asked for after it, and page three after page two.
              `page IssueComments_feedPagesQuery (consistency: next parameter changed) after ${one}`,
              `page IssueComments_feedPagesQuery (consistency: next parameter changed) after ${two}`,
            ];
      // The consistency requests go out once the page before them answered: waited for, not timed.
      await until(() => expect(sent().map(lineOf)).toEqual(expectedOf()), 5000);
      await until(() => expect(sent().length).toBe(server.requests.length - sentBefore));
      // Nothing more comes.
      await sleep(30);
      log.stop();
      const lines = log.lines.join('\n');
      const [one, two] = followed();
      expect(server.held, lines).toEqual([]);
      expect(sent().map(lineOf), lines).toEqual(expectedOf());
      expect(sent().length, lines).toBe(server.requests.length - sentBefore);
      const mutation = log[0]!;
      expect([mutation.kind, mutation.operation, mutation.reason, mutation.cause?.name]).toEqual([
        'mutation',
        action === 'edit' ? 'editComment' : 'deleteComment',
        'call',
        action === 'edit' ? 'editComment' : 'deleteComment',
      ]);
      // The consistency requests follow the answers that changed the page before them.
      if (action === 'approve') {
        expect(log.find((entry) => entry.id === one)?.operation, lines).toBe('IssueQuery');
        expect(log.find((entry) => entry.id === two)?.variables, lines).toEqual({ id: '1', after: '1c3' });
      }
    });
  }

  // The pages after page one are asked for again when page one's members (its items' keys,
  // in order) or its next parameter changed, not when only an item's fields did.
  for (const [change, edit, expected, asks] of [
    [
      'an edited field',
      (comments: Comment[]) => void (comments[0]!.body = 'edited'),
      'edited,1c2,1c3,1c4,1c5,1c6',
      false,
    ],
    [
      'an insert on page one',
      (comments: Comment[]) => void comments.unshift({ id: '1c0', body: '1c0' }),
      '1c0,1c1,1c2,1c3,1c4,1c5 +',
      true,
    ],
    ['a remove from page one', (comments: Comment[]) => void comments.splice(0, 1), '1c2,1c3,1c4,1c5,1c6', true],
  ] as const) {
    it(`${cacheName}: a parent refetch bringing ${change} ${asks ? 'asks for the later pages again' : 'asks for no page'}`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      seen.renders = [];
      view.render(app(client, h(Issue, { id: '1' })));
      await until(() => expect(view.text()).toBe('1c1,1c2 +'));
      await seen.feed!.loadMore();
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4,1c5,1c6'));
      const pageRequests = () =>
        server.requests.filter(({ operation }) => operation === 'IssueComments_feedPagesQuery').length;
      const before = pageRequests();
      edit(server.issues.get('1')!.comments);
      await refetch(seen.parent);
      await until(() => expect(view.text()).toBe(expected));
      await sleep(40);
      expect(view.text()).toBe(expected);
      if (asks) expect(pageRequests()).toBeGreaterThan(before);
      else expect(pageRequests()).toBe(before);
    });
  }

  if (cacheName === 'Graphcache')
    it(`${cacheName}: a mutation that patches a field of an item on page one asks for no page`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      let edit!: (id: string, body: string) => Promise<unknown>;
      function Editor() {
        const mutation = startMutation();
        edit = (id, body) => mutation(editComment, 'editComment', { id, body }, { optimistic: { id, body } });
        return null;
      }
      view.render(app(client, [h(Issue, { id: '1', key: 'issue' }), h(Editor, { key: 'editor' })]));
      await until(() => expect(view.text()).toBe('1c1,1c2 +'));
      await seen.feed!.loadMore();
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4,1c5,1c6'));
      const requests = server.requests.length;
      await edit('1c1', 'edited');
      await until(() => expect(view.text()).toBe('edited,1c2,1c3,1c4,1c5,1c6'));
      await sleep(40);
      // The mutation alone: Graphcache patches the comment where the parent shows it.
      expect(server.requests.slice(requests).map(({ operation }) => operation)).toEqual(['EditMutation']);
    });

  it(`${cacheName}: an optimistic edit of an item on page two shows during a parent refresh`, async () => {
    const server = createServer();
    const client = server.client(exchange());
    let edit!: (id: string, body: string) => Promise<unknown>;
    function Editor() {
      const mutation = startMutation();
      edit = (id, body) => mutation(editComment, 'editComment', { id, body }, { optimistic: { id, body } });
      return null;
    }
    seen.renders = [];
    view.render(app(client, [h(Issue, { id: '1', key: 'issue' }), h(Editor, { key: 'editor' })]));
    await until(() => expect(view.text()).toBe('1c1,1c2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4 +'));
    server.hold = (operation) => operation === 'EditMutation' || operation === 'IssueQuery';
    const edited = edit('1c3', 'edited');
    const refreshed = refetch(seen.parent);
    await until(() => expect(view.text()).toBe('1c1,1c2,edited,1c4 +'));
    server.hold = () => false;
    for (const entry of server.held.splice(0)) entry.go();
    await Promise.all([edited, refreshed]);
    await until(() => expect(view.text()).toBe('1c1,1c2,edited,1c4 +'));
    await sleep(30);
    expect(view.text()).toBe('1c1,1c2,edited,1c4 +');
  });
}
