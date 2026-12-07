/**
 * Feeds whose first page comes with their parent (`startPages(issue, (issue, after = null) =>
 * issue.comments({ first: 2, after }), next)`): page one is part of the parent's query,
 * later pages are read through `node(id:)`. Against a real GraphQL executor behind urql's
 * document cache and Graphcache. The same scenarios run in React and Preact.
 */
import { Client, cacheExchange, fetchExchange, type Exchange } from '@urql/core';
import { cacheExchange as graphcache } from '@urql/exchange-graphcache';
import { buildSchema, execute, parse } from 'graphql';
import { afterEach, expect, it } from 'vitest';
import { temporaryId, type OperationArtifact, type Pages } from '../src/index.ts';
import { connect } from '../src/client.ts';
import { holdFailures } from '../src/bindings.ts';
import type { Bindings, View } from './scenarios.ts';
import { until } from './scenarios.ts';

const schema = buildSchema(`
  type Query { issue(id: ID!): Issue node(id: ID!): Node }
  interface Node { id: ID! }
  type Issue implements Node {
    id: ID!
    title: String!
    comments(first: Int!, after: String): CommentConnection!
    list(offset: Int!, limit: Int!): [Comment!]!
  }
  type Comment implements Node { id: ID! body: String! }
  type CommentConnection { edges: [CommentEdge!]! pageInfo: PageInfo! }
  type CommentEdge { cursor: String! node: Comment! }
  type PageInfo { hasNextPage: Boolean! endCursor: String }
  type Mutation { editComment(id: ID!, body: String!): Comment addComment(issueId: ID!, body: String!): Comment! deleteComment(id: ID!): Boolean! }
`);

interface Comment {
  id: string;
  body: string;
}
interface Issue {
  id: string;
  title: string;
}

/** An in-process server whose answers the test can hold back. */
function createServer() {
  const server = {
    issues: new Map<string, Issue & { comments: Comment[] }>(
      ['1', '2'].map((id) => [id, { id, title: `issue ${id}`, comments: Array.from({ length: 6 }, (_, index) => ({ id: `${id}c${index + 1}`, body: `${id}c${index + 1}` })) }]),
    ),
    requests: [] as { operation: string; variables: Record<string, unknown> }[],
    /** Requests matching this wait until `release()`. */
    hold: (_operation: string, _variables: Record<string, unknown>) => false,
    held: [] as { operation: string; go: () => void }[],
    /** The next this many queries fail. */
    fail: 0,
    /** What `node(id:)` answers with: another issue makes the pages another issue's. */
    nodeOf: (id: string) => id,
    release(operation?: string) {
      const index = server.held.findIndex((entry) => operation === undefined || entry.operation === operation);
      if (index < 0) throw new Error(`nothing held for ${operation}`);
      server.held.splice(index, 1)[0]!.go();
    },
    client(cache: boolean | Exchange = true): Client {
      const exchanges = [...(cache === false ? [] : [cache === true ? cacheExchange : cache]), fetchExchange];
      return new Client({ url: 'http://localhost/graphql', exchanges, fetch, preferGetMethod: false });
    },
  };
  const connection = (issue: Issue & { comments: Comment[] }, { first, after }: { first: number; after?: string | null }) => {
    const start = after ? issue.comments.findIndex((comment) => comment.id === after) + 1 : 0;
    const slice = issue.comments.slice(start, start + first);
    return {
      edges: slice.map((node) => ({ cursor: node.id, node })),
      pageInfo: { hasNextPage: start + first < issue.comments.length, endCursor: slice.at(-1)?.id ?? null },
    };
  };
  const issueOf = (id: string) => {
    const issue = server.issues.get(id);
    return issue && {
      __typename: 'Issue',
      id: issue.id,
      title: issue.title,
      comments: (args: { first: number; after?: string | null }) => connection(issue, args),
      list: ({ offset, limit }: { offset: number; limit: number }) => issue.comments.slice(offset, offset + limit),
    };
  };
  const rootValue = {
    issue: ({ id }: { id: string }) => issueOf(id),
    node: ({ id }: { id: string }) => issueOf(server.nodeOf(id)),
    addComment: ({ issueId, body }: { issueId: string; body: string }) => {
      const comment = { id: `${issueId}c${server.issues.get(issueId)!.comments.length + 1}`, body };
      server.issues.get(issueId)!.comments.unshift(comment);
      return comment;
    },
    deleteComment: ({ id }: { id: string }) => {
      for (const issue of server.issues.values()) {
        const index = issue.comments.findIndex((candidate) => candidate.id === id);
        if (index >= 0) issue.comments.splice(index, 1);
      }
      return true;
    },
    editComment: ({ id, body }: { id: string; body: string }) => {
      for (const issue of server.issues.values()) {
        const comment = issue.comments.find((candidate) => candidate.id === id);
        if (comment) {
          comment.body = body;
          return comment;
        }
      }
      return null;
    },
  };
  const fetch = async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as { query: string; operationName: string; variables?: Record<string, unknown> };
    const variables = body.variables ?? {};
    server.requests.push({ operation: body.operationName, variables });
    if (server.hold(body.operationName, variables)) await new Promise<void>((go) => server.held.push({ operation: body.operationName, go }));
    else await new Promise((resolve) => setTimeout(resolve, 3));
    if (!body.query.trimStart().startsWith('mutation') && server.fail > 0) {
      server.fail--;
      return Response.json({ errors: [{ message: 'The server is down' }] });
    }
    const result = await execute({
      schema,
      document: parse(body.query),
      rootValue,
      variableValues: variables,
      fieldResolver(source, args, context, info) {
        const value = (source as Record<string, unknown>)[info.fieldName];
        return typeof value === 'function' ? value.call(source, args, context, info) : value;
      },
    });
    return Response.json(result);
  };
  return server;
}

const query = (name: string, document: string, more: Partial<OperationArtifact> = {}): OperationArtifact =>
  ({ kind: 'query', name, id: name, document, typenames: ['Issue', 'Comment', 'CommentConnection', 'CommentEdge', 'PageInfo'], ...more });

const CONNECTION = '{ __typename edges { __typename cursor node { __typename id body } } pageInfo { __typename hasNextPage endCursor } }';

/** `startQuery().issue({ id })` with `<IssueComments issue={issue} />`: page one of the comments rides along. */
const issueQuery = query('IssueQuery', `query IssueQuery($id: ID!) { issue(id: $id) { __typename id title comments_k: comments(after: null, first: 2) ${CONNECTION} } }`);

/** The pages operation: the same page function under `node(id:)`. */
const pagesQuery = query(
  'IssueComments_feedPagesQuery',
  `query IssueComments_feedPagesQuery($after: String, $id: ID!) { node(id: $id) { __typename ... on Issue { id comments_k: comments(after: $after, first: 2) ${CONNECTION} } } }`,
  { feed: { path: ['node'], keys: ['id'], type: 'Issue', via: 'node' } },
);

/** An offset-paginated list: its next parameter does not change when items move. */
const listParent = query('ListQuery', 'query ListQuery($id: ID!) { issue(id: $id) { __typename id title list_k: list(limit: 2, offset: 0) { __typename id body } } }');
const listPages = query(
  'IssueList_feedPagesQuery',
  'query IssueList_feedPagesQuery($offset: Int!, $id: ID!) { node(id: $id) { __typename ... on Issue { id list_k: list(limit: 2, offset: $offset) { __typename id body } } } }',
  { feed: { path: ['node'], keys: ['id'], type: 'Issue', via: 'node' } },
);

/** The same pages read through a `refetchFrom` that the test points at another issue. */
const fromQuery = query(
  'IssueComments_fromPagesQuery',
  `query IssueComments_fromPagesQuery($after: String, $id: ID!) { node(id: $id) { __typename ... on Issue { id comments_k: comments(after: $after, first: 2) ${CONNECTION} } } }`,
  { feed: { path: ['node'], keys: ['id'], type: 'Issue', via: 'refetchFrom' } },
);

const editComment: OperationArtifact = {
  kind: 'mutation',
  name: 'EditMutation',
  id: 'EditMutation',
  document: 'mutation EditMutation($id: ID!, $body: String!) { editComment(id: $id, body: $body) { __typename id body } }',
  typenames: ['Comment'],
  entities: { Comment: { keys: ['id'], fields: ['body'] } },
  optimistic: { keys: { Comment: ['id'] } },
};

/** `mutation.addComment(...)` with `insert: { into: feed }`, and `deleteComment` with `remove`. */
const addComment: OperationArtifact = {
  kind: 'mutation',
  name: 'AddMutation',
  id: 'AddMutation',
  document: 'mutation AddMutation($issueId: ID!, $body: String!) { addComment(issueId: $issueId, body: $body) { __typename id body } }',
  typenames: ['Comment'],
  entities: { Comment: { keys: ['id'], fields: ['body'] } },
};
const deleteComment: OperationArtifact = {
  kind: 'mutation',
  name: 'DeleteMutation',
  id: 'DeleteMutation',
  document: 'mutation DeleteMutation($id: ID!) { deleteComment(id: $id) }',
  typenames: [],
  entities: { Comment: { keys: ['id'], fields: [] } },
};

/** A parent that reads another list of the issue next to page one of the feed. */
const withListQuery = query(
  'IssueWithListQuery',
  `query IssueWithListQuery($id: ID!) { issue(id: $id) { __typename id title list_k: list(limit: 2, offset: 0) { __typename id body } comments_k: comments(after: null, first: 2) ${CONNECTION} } }`,
);

interface Connection {
  edges: { cursor: string; node: Comment }[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function nestedScenarios(view: View, bindings: Bindings): void {
  const { h, Suspense, Boundary } = view;
  const startQuery = bindings.startQuery as (artifact: OperationArtifact, variables?: object, options?: object) => { issue: Record<string, unknown> };
  const startPages = bindings.startPages as (...args: unknown[]) => Pages<unknown>;
  const startMutation = bindings.startMutation as () => (artifact: OperationArtifact, field: string, variables: object, options?: object) => Promise<unknown>;
  const { refetch } = bindings;

  let fallbacks = 0;
  const Fallback = () => {
    fallbacks++;
    return h('p', null, 'Loading');
  };
  const app = (client: Client, child: unknown) =>
    h(bindings.Provider, { value: client }, h(Boundary, null, h(Suspense, { fallback: h(Fallback, null) }, child)));

  const seen: { parent?: unknown; feed?: Pages<unknown>; renders: string[][] } = { renders: [] };

  function Comments({ issue, pages = pagesQuery }: { issue: Record<string, unknown>; pages?: OperationArtifact }) {
    const feed = startPages(
      pages,
      (after: string | null = null) => [{ after, id: issue.id }, after],
      issue,
      (source: Record<string, unknown>) => source.comments_k,
      (page: Connection) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
    );
    seen.feed = feed;
    const ids = (feed.pages as Connection[]).flatMap((page) => page.edges).map((edge) => edge.node.body);
    seen.renders.push(ids);
    return h('p', null, `${ids.join(',')}${feed.hasMore ? ' +' : ''}${feed.loading ? ' …' : ''}${feed.error ? ' !' : ''}`);
  }

  function Issue({ id, pages }: { id: string; pages?: OperationArtifact }) {
    const data = startQuery(issueQuery, { id });
    seen.parent = data;
    return h(Comments, { issue: data.issue, pages });
  }

  function List({ issue }: { issue: Record<string, unknown> }) {
    const feed = startPages(
      listPages,
      (offset = 0) => [{ offset, id: issue.id }, offset],
      issue,
      (source: Record<string, unknown>) => source.list_k,
      (page: Comment[], offset: number) => (page.length === 2 ? offset + 2 : undefined),
    );
    seen.feed = feed;
    const ids = (feed.pages as Comment[][]).flat().map((comment) => comment.body);
    seen.renders.push(ids);
    return h('p', null, `${ids.join(',')}${feed.hasMore ? ' +' : ''}`);
  }

  function ListIssue({ id }: { id: string }) {
    const data = startQuery(listParent, { id });
    seen.parent = data;
    return h(List, { issue: data.issue });
  }

  afterEach(() => {
    view.unmount();
    holdFailures(1000);
  });

  const caches = [['document cache', () => cacheExchange], ['Graphcache', () => graphcache()]] as const;

  /** Every render showed a list without an item twice, which is a prefix of one of the lists given. */
  const consistentRenders = (...lists: string[][]) => {
    for (const ids of seen.renders) {
      expect(new Set(ids).size).toBe(ids.length);
      expect(lists.some((list) => ids.every((id, index) => list[index] === id))).toBe(true);
    }
  };

  for (const [cacheName, exchange] of caches) {
    it(`${cacheName}: page one comes with the parent's request; loadMore asks for one page through node(id:)`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      seen.renders = [];
      view.render(app(client, h(Issue, { id: '1' })));
      await until(() => expect(view.text()).toBe('1c1,1c2 +'));
      expect(server.requests.map((request) => request.operation)).toEqual(['IssueQuery']);
      const before = fallbacks;
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4 +'));
      expect(server.requests.slice(1)).toEqual([{ operation: 'IssueComments_feedPagesQuery', variables: { after: '1c2', id: '1' } }]);
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4,1c5,1c6'));
      expect(server.requests).toHaveLength(3);
      expect(fallbacks).toBe(before);
    });

    it(`${cacheName}: a parent preloaded with connect(client) mounts with page one and sends nothing`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      const definition = { artifact: issueQuery, arity: 1 as const, variables: (id: unknown) => [{ id }, id] as const, read: (data: unknown) => data };
      await connect(client).preload(definition, '1');
      expect(server.requests).toHaveLength(1);
      function Preloaded() {
        const data = (bindings.startQuery as (definition: unknown, arg: unknown) => { issue: Record<string, unknown> })(definition, '1');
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
      const added = mutate(addComment, 'addComment', { issueId: '1', body: 'new' }, { insert: { into, value: { __typename: 'Comment', id: temporaryId(), body: 'new' } } });
      await until(() => expect(view.text()).toBe('new,1c1,1c2,1c3,1c4 +'));
      expect(other).toEqual(['1c1', '1c2']);
      const removed = mutate(deleteComment, 'deleteComment', { id: '1c3' }, { remove: { __typename: 'Comment', id: '1c3' } });
      await until(() => expect(view.text()).toBe('new,1c1,1c2,1c4 +'));
      server.hold = () => false;
      for (const entry of server.held.splice(0)) entry.go();
      await Promise.all([added, removed]);
      await sleep(50);
      // What the server says now: the new comment first, 1c3 gone; no item twice.
      // The server's comment took the temporary one's place (page one came with the parent's
      // refetch, which let the insert go); 1c3 is gone; no render showed an item twice.
      await until(() => expect(view.text()).toBe('new,1c1,1c2,1c4 +'));
      const ids = (seen.feed!.pages as Connection[]).flatMap((page) => page.edges).map((edge) => edge.node.id);
      expect(ids).toEqual(['1c7', '1c1', '1c2', '1c4']);
      for (const shown of seen.renders) expect(new Set(shown).size).toBe(shown.length);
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

  it('in development, pages read from another entity than the source throw a message naming refetchFrom', async () => {
    const server = createServer();
    server.nodeOf = () => '2';
    const client = server.client();
    view.render(app(client, h(Issue, { id: '1', pages: fromQuery })));
    await until(() => expect(view.text()).toBe('1c1,1c2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toMatch(/^error: /));
    expect(view.text()).toContain('IssueComments_fromPagesQuery read a later page from Issue {"id":"2"} through its refetchFrom');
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

}
