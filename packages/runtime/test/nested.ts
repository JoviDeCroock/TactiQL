/**
 * Feeds whose first page comes with their parent (`startPages(issue, (issue, after = null) =>
 * issue.comments({ first: 2, after }), next)`): page one is part of the parent's query,
 * later pages are read through `node(id:)`. Against a real GraphQL executor behind urql's
 * document cache and Graphcache. The same scenarios run in React and Preact.
 */
import { Client, cacheExchange, fetchExchange, type Exchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { relayPagination } from '@urql/exchange-graphcache/extras';
import { buildSchema, execute, parse } from 'graphql';
import { afterEach, expect, it as vitestIt, vi } from 'vitest';
import { temporaryId, toDocument, type OperationArtifact, type Pages } from '../src/index.ts';
import { connect } from '../src/client.ts';
import { overlayCount } from '../src/optimistic.ts';
import { holdFailures } from '../src/bindings.ts';
import { lineOf, requestLog } from '../src/testing.ts';
import { ssrExchange } from '@urql/core';
import type { Bindings, View } from './scenarios.ts';
import { quiet, until } from './scenarios.ts';
import { mirroredBindings, mirrorWith } from './mirror.ts';

const schema = buildSchema(`
  type Query {
    issue(id: ID!): Issue
    node(id: ID!): Node
    allComments(id: ID!): [Comment!]!
    section(id: ID!): Section
    rootComments(id: ID!, first: Int!, after: String): CommentConnection!
    rootHistory(id: ID!, last: Int!, before: String): CommentConnection!
    current: Issue
  }
  interface Node { id: ID! }
  type Issue implements Node {
    id: ID!
    title: String!
    comments(first: Int!, after: String): CommentConnection!
    list(offset: Int!, limit: Int!): [Comment!]!
    "The comments reversed, read from their end (see mirror.ts)."
    history(last: Int!, before: String): CommentConnection!
    tail(skip: Int!, limit: Int!): [Comment!]!
  }
  type Section { comments(first: Int!, after: String): CommentConnection! history(last: Int!, before: String): CommentConnection! }
  type Comment implements Node { id: ID! body: String! note: String }
  type CommentConnection { edges: [CommentEdge!]! pageInfo: PageInfo! }
  type CommentEdge { cursor: String! node: Comment! }
  type PageInfo { hasNextPage: Boolean! endCursor: String hasPreviousPage: Boolean! startCursor: String }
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
    /** Mutations fail, without running. */
    failMutations: false,
    /** Queries with this operation and variables are answered `{ "data": null }`: neither data nor errors. */
    emptyIf: (_operation: string, _variables: Record<string, unknown>) => false,
    /** What `node(id:)` answers with: another issue makes the pages another issue's. */
    nodeOf: (id: string) => id,
    failNoteFor: undefined as string | undefined,
    /** What `current` answers: a relation that may move to another issue, or to none. */
    currentId: '1' as string | null,
    /** Runs as each request comes in, before it is answered. */
    arrived: (_operation: string) => {},
    /** Where `addComment` puts the new comment in its issue's list. */
    addAt: 'start' as 'start' | 'end',
    release(operation?: string) {
      const index = server.held.findIndex((entry) => operation === undefined || entry.operation === operation);
      if (index < 0) throw new Error(`nothing held for ${operation}`);
      server.held.splice(index, 1)[0]!.go();
    },
    client(cache: boolean | Exchange = true, before?: Exchange): Client {
      const exchanges = [...(cache === false ? [] : [cache === true ? cacheExchange : cache]), ...(before ? [before] : []), fetchExchange];
      return new Client({ url: 'http://localhost/graphql', exchanges, fetch, preferGetMethod: false });
    },
  };
  const connection = (issue: Issue & { comments: Comment[] }, { first, after }: { first: number; after?: string | null }) => {
    const start = after ? issue.comments.findIndex((comment) => comment.id === after) + 1 : 0;
    const slice = issue.comments.slice(start, start + first);
    return {
      edges: slice.map((node) => ({ cursor: node.id, node })),
      pageInfo: { hasNextPage: start + first < issue.comments.length, endCursor: slice.at(-1)?.id ?? null, hasPreviousPage: start > 0, startCursor: slice[0]?.id ?? null },
    };
  };
  /** The comments reversed, read from their end: a `{ previous }` feed's list (see mirror.ts). */
  const history = (issue: Issue & { comments: Comment[] }, { last, before }: { last: number; before?: string | null }) => {
    const list = [...issue.comments].reverse();
    const found = before ? list.findIndex((comment) => comment.id === before) : -1;
    const end = found < 0 ? list.length : found;
    const start = Math.max(0, end - last);
    const slice = list.slice(start, end);
    return {
      edges: slice.map((node) => ({ cursor: node.id, node })),
      pageInfo: { hasNextPage: false, endCursor: slice.at(-1)?.id ?? null, hasPreviousPage: start > 0, startCursor: slice[0]?.id ?? null },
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
      history: (args: { last: number; before?: string | null }) => history(issue, args),
      tail: ({ skip, limit }: { skip: number; limit: number }) => {
        const list = [...issue.comments].reverse();
        return list.slice(Math.max(0, list.length - skip - limit), Math.max(0, list.length - skip));
      },
    };
  };
  const rootValue = {
    issue: ({ id }: { id: string }) => issueOf(id),
    current: () => (server.currentId === null ? null : issueOf(server.currentId)),
    node: ({ id }: { id: string }) => issueOf(server.nodeOf(id)),
    section: ({ id }: { id: string }) => ({
      comments: (args: { first: number; after?: string | null }) => connection(server.issues.get(id)!, args),
      history: (args: { last: number; before?: string | null }) => history(server.issues.get(id)!, args),
    }),
    allComments: ({ id }: { id: string }) => server.issues.get(id)!.comments,
    rootComments: ({ id, ...args }: { id: string; first: number; after?: string | null }) => connection(server.issues.get(id)!, args),
    rootHistory: ({ id, ...args }: { id: string; last: number; before?: string | null }) => history(server.issues.get(id)!, args),
    addComment: ({ issueId, body }: { issueId: string; body: string }) => {
      const comment = { id: `${issueId}c${server.issues.get(issueId)!.comments.length + 1}`, body };
      if (server.addAt === 'end') server.issues.get(issueId)!.comments.push(comment);
      else server.issues.get(issueId)!.comments.unshift(comment);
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
    server.arrived(body.operationName);
    if (server.hold(body.operationName, variables)) await new Promise<void>((go) => server.held.push({ operation: body.operationName, go }));
    else await new Promise((resolve) => setTimeout(resolve, 3));
    if (body.query.trimStart().startsWith('mutation') && server.failMutations) return Response.json({ errors: [{ message: 'The mutation failed' }] });
    if (!body.query.trimStart().startsWith('mutation') && server.emptyIf(body.operationName, variables)) return Response.json({ data: null });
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
        if (info.fieldName === 'note' && server.failNoteFor === (source as Comment).id) throw new Error('note resolver failed');
        const value = (source as Record<string, unknown>)[info.fieldName];
        return typeof value === 'function' ? value.call(source, args, context, info) : value;
      },
    });
    return Response.json(result);
  };
  return server;
}

/** A query as the compiler writes it: a pages operation lists the key fields of what its pages contain. */
const query = (name: string, document: string, more: Partial<OperationArtifact> = {}): OperationArtifact => ({
  kind: 'query',
  name,
  id: name,
  document,
  typenames: ['Issue', 'Comment', 'CommentConnection', 'CommentEdge', 'PageInfo'],
  ...(/Pages(Query)?$/.test(name) ? { keys: { Issue: ['id'], Comment: ['id'] } } : {}),
  ...more,
});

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

/**
 * A feed whose entity has no key lookup the compiler could use (no `node(id:)`, no config, no
 * `refetchFrom`): its own pages operation is never sent (the compiler emits it without a
 * document), and each query that selects its page one carries a route to it, with a pages
 * operation that walks the same path (`derivedRoutes` in the compiler's link.ts).
 */
const derivedFeed = { kind: 'query', name: 'Comments_feedPagesQuery', feed: { path: [], keys: ['id'], type: 'Issue', via: 'path' } } as unknown as OperationArtifact;
const derivedPages = (name: string, path: string, field: string, variables: string) => query(
  name,
  `query ${name}($after: String${variables}) { ${path} { __typename id comments_k: comments(after: $after, first: 2) ${CONNECTION} } }`,
  { feed: { path: [field], keys: ['id'], type: 'Issue', via: 'path' } },
);
const derivedIssuePages = derivedPages('DerivedIssue_Comments_feedPagesQuery', 'issue_k: issue(id: $id_)', 'issue_k', ', $id_: ID!');
const derivedIssue = query(
  'DerivedIssueQuery',
  `query DerivedIssueQuery($id: ID!) { issue_k: issue(id: $id) { __typename id title comments_k: comments(after: null, first: 2) ${CONNECTION} } }`,
  { routes: [{ feed: derivedFeed.name, path: ['issue_k'], bind: { id_: 'id' }, pages: derivedIssuePages }] },
);
/** Two places of the feed in one query, with different arguments: a route each. */
const leftPages = derivedPages('Pair_1_Comments_feedPagesQuery', 'left: issue(id: $left)', 'left', ', $left: ID!');
const rightPages = derivedPages('Pair_2_Comments_feedPagesQuery', 'right: issue(id: $right)', 'right', ', $right: ID!');
const pairQuery = query(
  'PairQuery',
  `query PairQuery($left: ID!, $right: ID!) { left: issue(id: $left) { __typename id title comments_k: comments(after: null, first: 2) ${CONNECTION} } ` +
    `right: issue(id: $right) { __typename id title comments_k: comments(after: null, first: 2) ${CONNECTION} } }`,
  { routes: [
    { feed: derivedFeed.name, path: ['left'], bind: { left: 'left' }, pages: leftPages },
    { feed: derivedFeed.name, path: ['right'], bind: { right: 'right' }, pages: rightPages },
  ] },
);
/** A relation that moves: `current` is whichever issue the server says now. */
const currentPages = derivedPages('Current_Comments_feedPagesQuery', 'current', 'current', '');
const currentQuery = query(
  'CurrentQuery',
  `query CurrentQuery { current { __typename id title comments_k: comments(after: null, first: 2) ${CONNECTION} } }`,
  { routes: [{ feed: derivedFeed.name, path: ['current'], bind: {}, pages: currentPages }] },
);

interface Connection {
  edges: { cursor: string; node: Comment }[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The nested feeds' operations for the mirrored list (see mirror.ts): `history`, `tail`, `rootHistory`. */
const mirrorNested = mirrorWith([
  [/(\b\w+: )?comments\(after: ([^,)]+), first: (\w+)\)/g, (alias, after, first) => `${alias ?? 'comments: '}history(before: ${after}, last: ${first})`],
  [/(\b\w+: )?list\(limit: (\w+), offset: ([^,)]+)\)/g, (alias, limit, offset) => `${alias ?? 'list: '}tail(limit: ${limit}, skip: ${offset})`],
  [/(\b\w+: )?rootComments\(id: (\$\w+), first: (\w+), after: ([^,)]+)\)/g, (alias, id, first, after) => `${alias ?? 'rootComments: '}rootHistory(id: ${id}, last: ${first}, before: ${after})`],
]);

/**
 * The nested feeds' scenarios; `previous` runs them again as `{ previous }` feeds over the
 * mirrored list, case for case (see mirror.ts): an insert at a feed's start goes at the
 * mirrored list's end.
 */
export function nestedScenarios(view: View, forward: Bindings, direction: 'next' | 'previous' = 'next'): void {
  const bindings = direction === 'previous' ? mirroredBindings(forward, mirrorNested) : forward;
  const mirrored = direction === 'previous';
  /** An operation a test runs itself (`connect(client)`, `client.query`): the mirrored list's for a `{ previous }` feed. */
  const asked = (artifact: OperationArtifact) => (mirrored ? mirrorNested(artifact) : artifact);
  /** The request log's reason for a page `loadMore()` (`loadPrevious()`) asked for. */
  const pageReason = mirrored ? '(page: previous)' : '(page)';
  /** A path in a page's data as errors name it (field names): the mirrored list's are `history` and `tail`, its items in list order. */
  const pathOf = (path: readonly (string | number)[], items = 2) => (mirrored
    ? path.map((step, index) => (step === 'comments' ? 'history' : step === 'list' ? 'tail' : typeof step === 'number' ? (path[index - 1] === 'list' ? step : items - 1 - step) : step))
    : path);
  const it = (direction === 'next' ? vitestIt : (name: string, fn: () => unknown, timeout?: number) => vitestIt(`${name} (a { previous } feed)`, fn as () => Promise<void>, timeout)) as typeof vitestIt;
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

  const seen: { parent?: unknown; feed?: Pages<unknown>; renders: string[][]; stale?: boolean[] } = { renders: [] };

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
    seen.stale?.push((bindings as Bindings & { isStale(target: unknown): boolean }).isStale(feed));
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
    const strictApp = (client: Client, child: unknown) => h(view.StrictMode, null, app(client, child));

    it(`an insert into a nested feed whose parent has no key fields shows where the parent's query has the list (${cacheName})`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      const parent = query('SectionQuery',
        `query SectionQuery($id: ID!) { section(id: $id) { __typename comments_k: comments(after: null, first: 2) ${CONNECTION} } }`);
      const pages = query('Section_feedPagesQuery',
        `query Section_feedPagesQuery($id: ID!, $after: String) { section(id: $id) { __typename comments_k: comments(after: $after, first: 2) ${CONNECTION} } }`,
        { feed: { path: ['section'], keys: [], type: 'Section', via: 'refetchFrom' } });
      let feed!: Pages<Connection>;
      let mutate!: ReturnType<typeof startMutation>;
      function Screen({ id }: { id: string }) {
        const { section } = startQuery(parent, { id }) as unknown as { section: Record<string, unknown> };
        mutate = startMutation();
        feed = startPages(
          pages, (after: string | null = null) => [{ after, id }, after], section,
          (source: Record<string, unknown>) => source.comments_k,
          (page: Connection) => page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined,
        ) as Pages<Connection>;
        return h('p', null, feed.pages.flatMap(({ edges }) => edges).map(({ node }) => node.body).join(','));
      }
      view.render(strictApp(client, h(Screen, { id: '1' })));
      await until(() => expect(view.text()).toBe('1c1,1c2'));
      await feed.loadMore();
      await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4'));
      server.hold = (operation) => operation === 'AddMutation';
      const added = mutate(addComment, 'addComment', { issueId: '1', body: 'draft' }, {
        insert: {
          into: { feed, type: 'Comment', edge: 'CommentEdge' },
          value: { __typename: 'Comment', id: temporaryId(), body: 'draft' },
        },
        refetch: false,
      });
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
      const rootPages = query('MergedCommentsPages', `query MergedCommentsPages($id: ID!, $after: String) { rootComments(id: $id, first: 2, after: $after) ${CONNECTION} }`);
      const next = (page: Connection) => page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined;
      for (const merging of cacheName === 'Graphcache' ? [true, false] : [false]) {
        const server = createServer();
        const client = server.client(merging ? graphcache({ resolvers: { Query: { [mirrored ? 'rootHistory' : 'rootComments']: relayPagination() } } }) : exchange());
        let feed!: Pages<Connection>;
        function Root() {
          feed = startPages(rootPages, (after: string | null = null) => [{ after, id: '1' }, after],
            (data: { rootComments: Connection }) => data.rootComments, next) as Pages<Connection>;
          return h('p', null, feed.pages.flatMap(({ edges }) => edges).map(({ node }) => node.body).join(','));
        }
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
          view.render(app(client, h(Root, null)));
          await until(() => expect(view.text()).toBe('1c1,1c2'));
          await feed.loadMore();
          await until(() => expect(feed.loading).toBe(false));
          await new Promise((resolve) => setTimeout(resolve, 50));
          const merged = warn.mock.calls.map((call) => String(call[0])).filter((message) => /came back with every item of page 1/.test(message));
          expect(merged).toEqual(merging
            ? [expect.stringMatching(new RegExp(`^tactiql: page 2 of MergedCommentsPages came back with every item of page 1 at its ${mirrored ? 'end' : 'start'}.*relayPagination\\(\\)`))]
            : []);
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
      const rootPages = query('RootCommentsPages', `query RootCommentsPages($id: ID!, $after: String) { rootComments(id: $id, first: 2, after: $after) ${CONNECTION} }`);
      const next = (page: Connection) => page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined;
      let rootFeed!: Pages<Connection>;
      let edit!: ReturnType<typeof startMutation>;
      let plainTarget: unknown;
      const plainIdentities: unknown[] = [];
      const rootRenders: string[] = [];
      function Plain() {
        const data = (startQuery(list, { id: '1' }) as unknown as { allComments: Comment[] });
        plainIdentities.push(data.allComments);
        plainTarget = data;
        return h('p', null, `[${data.allComments.map(({ body }) => body).join(',')}]`);
      }
      function Root() {
        rootFeed = startPages(
          rootPages, (after: string | null = null) => [{ after, id: '1' }, after],
          (data: { rootComments: Connection }) => data.rootComments, next,
        ) as Pages<Connection>;
        const bodies = rootFeed.pages.flatMap(({ edges }) => edges).map(({ node }) => node.body).join(',');
        rootRenders.push(bodies);
        return h('p', null, `[${bodies}]`);
      }
      function Mutator() {
        edit = startMutation();
        return null;
      }
      const render = (duplicate: boolean) => view.render(strictApp(client, [
        h(Mutator, { key: 'mutator' }), h(Plain, { key: 'plain' }),
        h(Root, { key: 'root' }), h(Issue, { key: 'issue', id: '1' }),
        duplicate ? h(Plain, { key: 'other' }) : null,
      ]));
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
      const changed = edit(editComment, 'editComment', { id: '1c3', body: 'edited' }, { optimistic: { id: '1c3', body: 'edited' } });
      try {
        await until(() => expect(view.text()).toBe('[1c1,1c2,edited,1c4,1c5,1c6][1c1,1c2,edited,1c4]1c1,1c2,edited,1c4 +'));
        render(true);
        await until(() => expect(view.text()).toBe('[1c1,1c2,edited,1c4,1c5,1c6][1c1,1c2,edited,1c4]1c1,1c2,edited,1c4 +[1c1,1c2,edited,1c4,1c5,1c6]'));
        render(false);
        await until(() => expect(view.text()).toBe('[1c1,1c2,edited,1c4,1c5,1c6][1c1,1c2,edited,1c4]1c1,1c2,edited,1c4 +'));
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
        const rootPages = query('RootCommentsPages', `query RootCommentsPages($id: ID!, $after: String) { rootComments(id: $id, first: 2, after: $after) ${CONNECTION} }`);
        const next = (page: Connection) => page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined;
        let rootFeed!: Pages<Connection>;
        let mutate!: ReturnType<typeof startMutation>;
        function Plain() {
          const data = (startQuery(list, { id: '1' }) as unknown as { allComments: Comment[] });
          return h('p', null, `[${data.allComments.map(({ body }) => body).join(',')}]`);
        }
        function Root() {
          rootFeed = startPages(
            rootPages, (after: string | null = null) => [{ after, id: '1' }, after],
            (data: { rootComments: Connection }) => data.rootComments, next,
          ) as Pages<Connection>;
          return h('p', null, `[${rootFeed.pages.flatMap(({ edges }) => edges).map(({ node }) => node.body).join(',')}]`);
        }
        function Mutator() {
          mutate = startMutation();
          return null;
        }
        view.render(app(client, [h(Mutator, { key: 'mutator' }), h(Plain, { key: 'plain' }), h(Root, { key: 'root' }), h(Issue, { key: 'issue', id: '1' })]));
        const all = '[1c1,1c2,1c3,1c4,1c5,1c6]';
        await until(() => expect(view.text()).toBe(`${all}[1c1,1c2]1c1,1c2 +`));
        await Promise.all([rootFeed.loadMore(), seen.feed!.loadMore()]);
        await until(() => expect(view.text()).toBe(`${all}[1c1,1c2,1c3,1c4]1c1,1c2,1c3,1c4 +`));
        // As the compiler writes `remove: { from: feed, value: [first, third] }`.
        const from = { feed: target === 'nested' ? seen.feed : rootFeed, type: 'Comment', edge: 'CommentEdge' };
        const value = [{ __typename: 'Comment', id: '1c1' }, { __typename: 'Comment', id: '1c3' }];
        const removed = target === 'nested' ? `${all}[1c1,1c2,1c3,1c4]1c2,1c4 +` : `${all}[1c2,1c4]1c1,1c2,1c3,1c4 +`;
        server.hold = (operation) => operation === 'DeleteMutation';
        server.failMutations = true;
        const failing = mutate(deleteComment, 'deleteComment', { id: '1c1' }, { remove: { from, value } }).then(() => 'resolved', () => 'rejected');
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
        const succeeding = mutate(deleteComment, 'deleteComment', { id: '1c1' }, { remove: { from, value: value.slice(0, 1) } });
        const pending = target === 'nested' ? `${all}[1c1,1c2,1c3,1c4]1c2,1c3,1c4 +` : `${all}[1c2,1c3,1c4]1c1,1c2,1c3,1c4 +`;
        await until(() => expect(view.text()).toBe(pending));
        server.hold = () => false;
        server.release();
        await succeeding;
        await until(() => expect(view.text()).toBe(target === 'nested' ? `${all}[1c1,1c2,1c3,1c4]1c2,1c3,1c4,1c5 +` : `${all}[1c2,1c3,1c4,1c5]1c1,1c2,1c3,1c4 +`));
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
      const offsets = server.requests.filter(({ operation }) => operation === listPages.name).map(({ variables }) => variables.offset);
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
        if (operation === listPages.name) server.issues.get('1')!.comments.unshift({ id: `1n${++added}`, body: `1n${added}` });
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
          pagesQuery, (after: string | null = null) => [{ after, id: issue.id }, after],
          issue, (source: Record<string, unknown>) => source.comments_k,
          (page: Connection) => page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined,
        ) as Pages<Connection>;
        feeds.set(label, feed);
        return h('p', null, `[${feed.pages.flatMap(({ edges }) => edges.map(({ node }) => node.body)).join(',')}]`);
      }
      function Parent({ second }: { second: boolean }) {
        const data = startQuery(issueQuery, { id: '1' }, { keepPrevious: true });
        edit = startMutation();
        return [h(Reader, { issue: data.issue, label: 'a', key: 'a' }), second ? h(Reader, { issue: data.issue, label: 'b', key: 'b' }) : null];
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
      const edited = edit(editComment, 'editComment', { id: '1c3', body: 'new body' }, { optimistic: { id: '1c3', body: 'new body' } });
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
      const added = mutate(addComment, 'addComment', { issueId: '1', body: 'draft for issue one' }, {
        insert: {
          into: { feed: seen.feed, type: 'Comment', edge: 'CommentEdge' },
          value: { __typename: 'Comment', id: temporaryId(), body: 'draft for issue one' },
        },
        refetch: false,
      });
      try {
        await until(() => expect(view.text()).toBe('draft for issue one,1c1,1c2 +'));
        seen.renders = [];
        view.render(strictApp(client, h(Screen, { id: '2' })));
        await until(() => expect(view.text()).toContain('2c1,2c2 +'));
        await sleep(50);
        expect(seen.renders.filter((items) => items.includes('2c1') && items.includes('draft for issue one'))).toEqual([]);
        // Back to issue one while the create is still running: its draft is there again.
        view.render(strictApp(client, h(Screen, { id: '1' })));
        await until(() => expect(view.text()).toBe('draft for issue one,1c1,1c2 +'));
      } finally {
        server.hold = () => false;
        for (const entry of server.held.splice(0)) entry.go();
        await added;
      }
    });

    for (const [partial, wrapped] of [[true, false], [false, false], [true, true], [false, true]] as const) {
      // A page function that returns an object holding the list: the same list's errors.
      it(`a nested feed${partial ? ' with partial' : ''} ${partial ? 'reports' : 'throws'} the errors inside its list of the page its parent brought${wrapped ? ', its page function returning { list }' : ''} (${cacheName})`, async () => {
        const server = createServer();
        server.failNoteFor = '1c1';
        const client = server.client(exchange());
        const connection = CONNECTION.replace('id body', 'id body note');
        // The parent reads another list with the same comment: its error there is not the feed's.
        const parent = query('IssueNotesQuery', `query IssueNotesQuery($id: ID!) { issue(id: $id) { __typename id list_k: list(limit: 1, offset: 0) { __typename id note } comments_k: comments(after: null, first: 2) ${connection} } }`);
        const pages = query('IssueNotes_feedPagesQuery',
          `query IssueNotes_feedPagesQuery($id: ID!, $after: String) { node(id: $id) { __typename ... on Issue { id comments_k: comments(after: $after, first: 2) ${connection} } } }`,
          { feed: { path: ['node'], keys: ['id'], type: 'Issue', via: 'node' } });
        const { errorsOf } = bindings as Bindings & { errorsOf(target: unknown): readonly { message: string; path?: readonly unknown[] }[] };
        let firstPageErrors: ReturnType<typeof errorsOf> = [];
        let queryErrors: ReturnType<typeof errorsOf> = [];
        function Screen() {
          const data = startQuery(parent, { id: '1' }, { partial: true });
          queryErrors = errorsOf(data);
          const feed = startPages(
            pages, (after: string | null = null) => [{ after, id: data.issue.id }, after], data.issue,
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
          expect(firstPageErrors).toMatchObject([{ message: 'note resolver failed', path: pathOf(['issue', 'comments', 'edges', 0, 'node', 'note']) }]);
        } else {
          // As a feed's own first page with errors: to the error boundary.
          await until(() => expect(view.text()).toBe(`error: IssueNotesQuery failed at ${pathOf(['issue', 'comments', 'edges', 0, 'node', 'note']).join('.')}: note resolver failed`));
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
      for (const ids of seen.renders) expect(ids.every((id) => id.startsWith('1c')) || ids.every((id) => id.startsWith('2c'))).toBe(true);
    });

    it(`a later page of the pages operation answered with neither data nor errors is asked once, shows feed.error, and loadMore() asks again (${cacheName})`, async () => {
      const server = createServer();
      let empty = true;
      server.emptyIf = (operation, variables) => empty && operation === 'IssueComments_feedPagesQuery' && variables.after === '1c2';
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
          return h('p', null, `${name}: ${feed.pages.flatMap((page) => page.edges).map((edge) => edge.node.body).join(',')}; `);
        }
        const screen = (id: string) => strictApp(client, [h(Reader, { key: 'other', name: 'other', id: '1' }), h(Reader, { key: 'caller', name: 'caller', id })]);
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
        const changed = (change === 'a remove'
          ? mutate(deleteComment, 'deleteComment', { id: '1c5' }, { remove: { from, value: { __typename: 'Comment', id: '1c5' } }, refetch: false })
          : mutate(addComment, 'addComment', { issueId: '1', body: 'draft' }, {
              insert: { into: from, value: { __typename: 'Comment', id: temporaryId(), body: 'draft' }, ...(change === 'an insert at the end' ? { at: 'end' } : {}) },
              refetch: false,
            })
        ).catch((error: unknown) => error);
        const during = change === 'a remove' ? '1c1,1c2,1c3,1c4,1c6' : change === 'an insert at the end' ? `${all},draft` : `draft,${all}`;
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
        server.hold = (operation, variables) => operation === (change === 'insert' ? 'AddMutation' : 'DeleteMutation') || (operation === 'IssueQuery' && variables.id === '2');
        server.failMutations = true;
        const feed = seen.feed;
        const changed = (change === 'insert'
          ? mutate(addComment, 'addComment', { issueId: '1', body: 'draft' }, {
              insert: { into: { feed, type: 'Comment', edge: 'CommentEdge' }, value: { __typename: 'Comment', id: temporaryId(), body: 'draft' } },
            })
          : mutate(deleteComment, 'deleteComment', { id: '1c3' }, { remove: { __typename: 'Comment', id: '1c3' } })
        ).then(() => 'resolved', () => 'rejected');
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
        const parent = query('IssueNotesQuery', `query IssueNotesQuery($id: ID!) { issue(id: $id) { __typename id comments_k: comments(after: null, first: 2) ${connection} } }`);
        const pages = query('IssueNotes_feedPagesQuery',
          `query IssueNotes_feedPagesQuery($id: ID!, $after: String) { node(id: $id) { __typename ... on Issue { id comments_k: comments(after: $after, first: 2) ${connection} } } }`,
          { feed: { path: ['node'], keys: ['id'], type: 'Issue', via: 'node' } });
        const { errorsOf } = bindings as Bindings & { errorsOf(target: unknown): readonly { message: string; path?: readonly unknown[] }[] };
        let errors: ReturnType<typeof errorsOf> = [];
        function Screen() {
          const data = startQuery(parent, { id: '1' });
          const feed = startPages(
            pages, (after: string | null = null) => [{ after, id: data.issue.id }, after], data.issue,
            (source: Record<string, unknown>) => source.comments_k,
            (page: Connection) => page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined,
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
          expect(errors).toMatchObject([{ message: 'note resolver failed', path: pathOf(['node', 'comments', 'edges', 0, 'node', 'note']) }]);
        } else {
          await until(() => expect(view.text()).toBe('1c1,1c2 + !'));
        }
      });
    }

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
      const definition = { artifact: asked(issueQuery), arity: 1 as const, variables: (id: unknown) => [{ id }, id] as const, read: (data: unknown) => data };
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
      const added = mutate(addComment, 'addComment', { issueId: '1', body: 'new' }, { insert: { into, value: { __typename: 'Comment', id: temporaryId(), body: 'new' } } });
      await until(() => expect(view.text()).toBe('new,1c1,1c2,1c3,1c4 +'));
      // The parent's other list, read as it is (in list order: the mirrored list's other way round).
      expect(other).toEqual(mirrored ? ['1c2', '1c1'] : ['1c1', '1c2']);
      const removed = mutate(deleteComment, 'deleteComment', { id: '1c3' }, { remove: { __typename: 'Comment', id: '1c3' } });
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
        let mutate!: (artifact: OperationArtifact, field: string, variables: object, options?: object) => Promise<unknown>;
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
        await mutate(addComment, 'addComment', { issueId: '1', body: 'new' }, {
          insert: { into: { feed: seen.feed, type: 'Comment', edge: 'CommentEdge' }, value: { __typename: 'Comment', id: temporaryId(), body: 'new' }, ...(at === 'end' ? { at: 'end' } : {}) },
        });
        const asked = () => server.requests.slice(sent).map(({ operation, variables }) => (operation === 'IssueComments_feedPagesQuery' ? `after ${variables.after}` : operation));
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

    for (const [where, id] of [['page one', '1c1'], ['page two', '1c3'], ['the last page', '1c5']] as const) {
      for (const [refetchOption, strict] of [[undefined, true], [false, true], [undefined, false]] as const) {
        it(`${cacheName}: an item removed from ${where} of a nested feed${refetchOption === false ? ' (refetch: false)' : ''}${strict ? '' : ' outside StrictMode'} never shows again`, async () => {
          const server = createServer();
          const client = server.client(exchange());
          let mutate!: (artifact: OperationArtifact, field: string, variables: object, options?: object) => Promise<unknown>;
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
          const removed = mutate(deleteComment, 'deleteComment', { id }, { remove: { __typename: 'Comment', id }, ...(refetchOption === false ? { refetch: false } : {}) });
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
    for (const [action, late] of [['edit', false], ['approve', false], ['approve', true]] as const) {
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
        if (action === 'approve' && !late) server.hold = (operation, variables) => operation === 'IssueComments_feedPagesQuery' && variables.after === '1c3';
        if (late) {
          server.hold = (operation, variables) => operation === 'IssueComments_feedPagesQuery' && variables.after === '1c2';
          void until(() => expect(server.requests.some((request) => request.operation === 'IssueComments_feedPagesQuery' && request.variables.after === '1c3')).toBe(true), 1500).then(() => {
            server.hold = () => false;
            for (const entry of server.held.splice(0)) entry.go();
          });
        }
        if (action === 'edit') await mutate(editComment, 'editComment', { id: '1c3', body: 'edited' }, { optimistic: { id: '1c3', body: 'edited' } });
        else await mutate(deleteComment, 'deleteComment', { id: '1c1' }, { remove: { from: { feed: seen.feed, type: 'Comment', edge: 'CommentEdge' }, value: { __typename: 'Comment', id: '1c1' } }, refetch: ['Comment'] });
        await until(() => expect(view.text()).toBe(action === 'edit' ? '1c1,1c2,edited,1c4,1c5,1c6' : '1c2,1c3,1c4,1c5,1c6'));
        // What reached the server, and why: the entries the network answered (a cache may answer others).
        const sent = () => log.filter((entry) => entry.outcome === 'network');
        if (action === 'approve' && !late) {
          await until(() => expect(server.held).toHaveLength(1));
          server.hold = () => false;
          server.release();
        }
        // Late, which answers came first differs: the requests the consistency ones follow are read off the log, and checked below.
        const followed = () => (late ? sent().filter((entry) => entry.reason === 'consistency').map((entry) => entry.after) : cacheName === 'Graphcache' ? [8, 11] : [4, 5]);
        const expectedOf = ([one, two] = followed()) => action === 'edit'
          ? [
              'mutation editComment (call)',
              // The document cache asks again for every list of the type the mutation returned; Graphcache patches the comment.
              ...(cacheName === 'Graphcache' ? [] : [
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
        expect([mutation.kind, mutation.operation, mutation.reason, mutation.cause?.name]).toEqual(['mutation', action === 'edit' ? 'editComment' : 'deleteComment', 'call', action === 'edit' ? 'editComment' : 'deleteComment']);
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
      ['an edited field', (comments: Comment[]) => void (comments[0]!.body = 'edited'), 'edited,1c2,1c3,1c4,1c5,1c6', false],
      ['an insert on page one', (comments: Comment[]) => void comments.unshift({ id: '1c0', body: '1c0' }), '1c0,1c1,1c2,1c3,1c4,1c5 +', true],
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
        const pageRequests = () => server.requests.filter(({ operation }) => operation === 'IssueComments_feedPagesQuery').length;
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

    if (cacheName === 'Graphcache') it(`${cacheName}: a mutation that patches a field of an item on page one asks for no page`, async () => {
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
    server.requests.filter((request) => request.operation.endsWith('_feedPagesQuery')).map((request) => [request.operation, request.variables]);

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
      expect(sent.slice(1).map((entry) => entry.variables), lines).toEqual([{ after: '1c2', id_: '1' }, { after: '1c4', id_: '1' }]);
    });

    it(`${cacheName}: two places of a derived feed in one query read their later pages by their own routes`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      function Pair() {
        const data = startQuery(pairQuery, { left: '1', right: '2' }) as unknown as { left: Record<string, unknown>; right: Record<string, unknown> };
        return h('div', null, h(DerivedComments, { issue: data.left, label: 'left' }), h(DerivedComments, { issue: data.right, label: 'right' }));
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
      await until(() => expect(server.requests.some((request) => request.operation === 'DerivedIssueQuery' && request.variables.id === '2')).toBe(true));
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
      expect(server.requests.at(-1)).toEqual({ operation: 'DerivedIssue_Comments_feedPagesQuery', variables: { after: '1c2', id_: '2' } });
      void more;
    });

    it(`${cacheName}: a derived feed started from data of api.fetch() and of a restored server render reads later pages by its route`, async () => {
      const server = createServer();
      const definition = { artifact: asked(derivedIssue), arity: 1 as const, variables: (id: unknown) => [{ id }, id] as const, read: (data: unknown) => data };
      const fetched = (await connect(server.client(exchange())).fetch(definition, '1')) as { issue_k: Record<string, unknown> };
      const fetchClient = server.client(exchange());
      view.render(app(fetchClient, h(DerivedComments, { issue: fetched.issue_k })));
      await until(() => expect(view.text()).toBe('1c1,1c2 +'));
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('1c1,1c2,1c3,1c4 +'));
      expect(pagesSent(server)).toEqual([['DerivedIssue_Comments_feedPagesQuery', { after: '1c2', id_: '1' }]]);
      view.unmount();
      // A server render's results, restored in the browser: nothing is sent for page one.
      const rendering = ssrExchange({ isClient: false });
      await server.client(exchange(), rendering).query(toDocument(asked(derivedIssue)), { id: '2' }).toPromise();
      const client = server.client(exchange(), ssrExchange({ isClient: true, initialState: rendering.extractData() }));
      const sent = server.requests.length;
      view.render(app(client, h(DerivedIssue, { id: '2' })));
      await until(() => expect(view.text()).toBe('2c1,2c2 +'));
      expect(server.requests.length).toBe(sent);
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('2c1,2c2,2c3,2c4 +'));
      expect(server.requests.slice(sent)).toEqual([{ operation: 'DerivedIssue_Comments_feedPagesQuery', variables: { after: '2c2', id_: '2' } }]);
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
      const edited = mutate(editComment, 'editComment', { id: '1c1', body: 'edited' }, { optimistic: { id: '1c1', body: 'edited' }, refetch: false });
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
      await until(() => expect(view.text()).toMatch(cacheName === 'Graphcache' ? /^(1c1,1c2 \+ !|2c1,2c2 \+)$/ : /^1c1,1c2 \+ !$/));
      if (view.text().endsWith('!')) {
        expect(String(seen.feed!.error)).toContain('Current_Comments_feedPagesQuery asked for a later page through the path CurrentQuery took to its Issue, and that path leads to Issue {"id":"2"} now, not to {"id":"1"}');
        // refetch(feed) reads page one through the path too: the list is issue 2's from its start.
        await refetch(seen.feed);
      }
      await until(() => expect(view.text()).toBe('2c1,2c2 +'));
      // Never a list of both issues' pages.
      for (const ids of seen.renders) expect(ids.some((id) => id.startsWith('1')) && ids.some((id) => id.startsWith('2'))).toBe(false);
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
      const added = mutate(addComment, 'addComment', { issueId: '1', body: 'new' }, { insert: { into, value: { __typename: 'Comment', id: temporaryId(), body: 'new' } }, refetch: false });
      await until(() => expect(view.text()).toBe('new,1c1,1c2,1c3,1c4 +'));
      const removed = mutate(deleteComment, 'deleteComment', { id: '1c3' }, { remove: { from: { feed: seen.feed, type: 'Comment', edge: 'CommentEdge' }, value: { __typename: 'Comment', id: '1c3' } }, refetch: false });
      await until(() => expect(view.text()).toBe('new,1c1,1c2,1c4 +'));
      server.hold = () => false;
      for (const entry of server.held.splice(0)) entry.go();
      await Promise.all([added, removed]);
    });

    it(`${cacheName}: a derived feed given an object no query handed out says why it cannot read later pages`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      // Plain data, as a server component's props arrive: the note is on the object the query handed out, not on this one.
      const definition = { artifact: asked(derivedIssue), arity: 1 as const, variables: (id: unknown) => [{ id }, id] as const, read: (data: unknown) => data };
      const fetched = (await connect(client).fetch(definition, '1')) as { issue_k: Record<string, unknown> };
      const plain = JSON.parse(JSON.stringify(fetched.issue_k)) as Record<string, unknown>;
      view.render(app(client, h(DerivedComments, { issue: plain })));
      await until(() => expect(view.text()).toBe('1c1,1c2 +'));
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('1c1,1c2 + !'));
      expect(String(seen.feed!.error)).toContain("Comments_feedPagesQuery cannot read later pages: they read the Issue again by the path the parent's query took to it");
      await expect(refetch(seen.feed)).rejects.toThrow('cannot read later pages');
      expect(pagesSent(server)).toEqual([]);
    });
  }
}
