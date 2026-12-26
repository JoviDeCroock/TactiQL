/**
 * The server, its schema and the artifacts of the nested feeds' scenarios (`suite.ts` and its parts):
 * issues with comments, a real GraphQL executor behind urql's document cache and Graphcache, and the
 * mirrored operations of the `{ previous }` direction.
 */
import { Client, cacheExchange, fetchExchange, type Exchange } from '@urql/core';
import { buildSchema, execute, parse } from 'graphql';
import type { OperationArtifact } from '../../src/index.ts';
import { mirrorWith } from '../mirror.ts';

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

export interface Comment {
  id: string;
  body: string;
}
interface Issue {
  id: string;
  title: string;
}

/** An in-process server whose answers the test can hold back. */
export function createServer() {
  const server = {
    issues: new Map<string, Issue & { comments: Comment[] }>(
      ['1', '2'].map((id) => [
        id,
        {
          id,
          title: `issue ${id}`,
          comments: Array.from({ length: 6 }, (_, index) => ({ id: `${id}c${index + 1}`, body: `${id}c${index + 1}` })),
        },
      ]),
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
    /** Holds nothing more, and lets go of everything held. */
    releaseAll() {
      server.hold = () => false;
      for (const entry of server.held.splice(0)) entry.go();
    },
    client(cache: boolean | Exchange = true, before?: Exchange): Client {
      const exchanges = [
        ...(cache === false ? [] : [cache === true ? cacheExchange : cache]),
        ...(before ? [before] : []),
        fetchExchange,
      ];
      return new Client({ url: 'http://localhost/graphql', exchanges, fetch, preferGetMethod: false });
    },
  };
  const connection = (
    issue: Issue & { comments: Comment[] },
    { first, after }: { first: number; after?: string | null },
  ) => {
    const start = after ? issue.comments.findIndex((comment) => comment.id === after) + 1 : 0;
    const slice = issue.comments.slice(start, start + first);
    return {
      edges: slice.map((node) => ({ cursor: node.id, node })),
      pageInfo: {
        hasNextPage: start + first < issue.comments.length,
        endCursor: slice.at(-1)?.id ?? null,
        hasPreviousPage: start > 0,
        startCursor: slice[0]?.id ?? null,
      },
    };
  };
  /** The comments reversed, read from their end: a `{ previous }` feed's list (see mirror.ts). */
  const history = (
    issue: Issue & { comments: Comment[] },
    { last, before }: { last: number; before?: string | null },
  ) => {
    const list = [...issue.comments].reverse();
    const found = before ? list.findIndex((comment) => comment.id === before) : -1;
    const end = found < 0 ? list.length : found;
    const start = Math.max(0, end - last);
    const slice = list.slice(start, end);
    return {
      edges: slice.map((node) => ({ cursor: node.id, node })),
      pageInfo: {
        hasNextPage: false,
        endCursor: slice.at(-1)?.id ?? null,
        hasPreviousPage: start > 0,
        startCursor: slice[0]?.id ?? null,
      },
    };
  };
  const issueOf = (id: string) => {
    const issue = server.issues.get(id);
    return (
      issue && {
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
      }
    );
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
    rootComments: ({ id, ...args }: { id: string; first: number; after?: string | null }) =>
      connection(server.issues.get(id)!, args),
    rootHistory: ({ id, ...args }: { id: string; last: number; before?: string | null }) =>
      history(server.issues.get(id)!, args),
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
    const body = JSON.parse(String(init?.body)) as {
      query: string;
      operationName: string;
      variables?: Record<string, unknown>;
    };
    const variables = body.variables ?? {};
    server.requests.push({ operation: body.operationName, variables });
    server.arrived(body.operationName);
    if (server.hold(body.operationName, variables))
      await new Promise<void>((go) => server.held.push({ operation: body.operationName, go }));
    else await new Promise((resolve) => setTimeout(resolve, 3));
    if (body.query.trimStart().startsWith('mutation') && server.failMutations)
      return Response.json({ errors: [{ message: 'The mutation failed' }] });
    if (!body.query.trimStart().startsWith('mutation') && server.emptyIf(body.operationName, variables))
      return Response.json({ data: null });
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
        if (info.fieldName === 'note' && server.failNoteFor === (source as Comment).id)
          throw new Error('note resolver failed');
        const value = (source as Record<string, unknown>)[info.fieldName];
        return typeof value === 'function' ? value.call(source, args, context, info) : value;
      },
    });
    return Response.json(result);
  };
  return server;
}

/** A query as the compiler writes it: a pages operation lists the key fields of what its pages contain. */
export const query = (name: string, document: string, more: Partial<OperationArtifact> = {}): OperationArtifact => ({
  kind: 'query',
  name,
  id: name,
  document,
  typenames: ['Issue', 'Comment', 'CommentConnection', 'CommentEdge', 'PageInfo'],
  ...(/Pages(Query)?$/.test(name) ? { keys: { Issue: ['id'], Comment: ['id'] } } : {}),
  ...more,
});

export const CONNECTION =
  '{ __typename edges { __typename cursor node { __typename id body } } pageInfo { __typename hasNextPage endCursor } }';

/** `startQuery().issue({ id })` with `<IssueComments issue={issue} />`: page one of the comments rides along. */
export const issueQuery = query(
  'IssueQuery',
  `query IssueQuery($id: ID!) { issue(id: $id) { __typename id title comments_k: comments(after: null, first: 2) ${CONNECTION} } }`,
);

/** The pages operation: the same page function under `node(id:)`. */
export const pagesQuery = query(
  'IssueComments_feedPagesQuery',
  `query IssueComments_feedPagesQuery($after: String, $id: ID!) { node(id: $id) { __typename ... on Issue { id comments_k: comments(after: $after, first: 2) ${CONNECTION} } } }`,
  { feed: { path: ['node'], keys: ['id'], type: 'Issue', via: 'node' } },
);

/** An offset-paginated list: its next parameter does not change when items move. */
export const listParent = query(
  'ListQuery',
  'query ListQuery($id: ID!) { issue(id: $id) { __typename id title list_k: list(limit: 2, offset: 0) { __typename id body } } }',
);
export const listPages = query(
  'IssueList_feedPagesQuery',
  'query IssueList_feedPagesQuery($offset: Int!, $id: ID!) { node(id: $id) { __typename ... on Issue { id list_k: list(limit: 2, offset: $offset) { __typename id body } } } }',
  { feed: { path: ['node'], keys: ['id'], type: 'Issue', via: 'node' } },
);

/** The same pages read through a `refetchFrom` that the test points at another issue. */
export const fromQuery = query(
  'IssueComments_fromPagesQuery',
  `query IssueComments_fromPagesQuery($after: String, $id: ID!) { node(id: $id) { __typename ... on Issue { id comments_k: comments(after: $after, first: 2) ${CONNECTION} } } }`,
  { feed: { path: ['node'], keys: ['id'], type: 'Issue', via: 'refetchFrom' } },
);

export const editComment: OperationArtifact = {
  kind: 'mutation',
  name: 'EditMutation',
  id: 'EditMutation',
  document:
    'mutation EditMutation($id: ID!, $body: String!) { editComment(id: $id, body: $body) { __typename id body } }',
  typenames: ['Comment'],
  entities: { Comment: { keys: ['id'], fields: ['body'] } },
  optimistic: { keys: { Comment: ['id'] } },
};

/** `mutation.addComment(...)` with `insert: { into: feed }`, and `deleteComment` with `remove`. */
export const addComment: OperationArtifact = {
  kind: 'mutation',
  name: 'AddMutation',
  id: 'AddMutation',
  document:
    'mutation AddMutation($issueId: ID!, $body: String!) { addComment(issueId: $issueId, body: $body) { __typename id body } }',
  typenames: ['Comment'],
  entities: { Comment: { keys: ['id'], fields: ['body'] } },
};
export const deleteComment: OperationArtifact = {
  kind: 'mutation',
  name: 'DeleteMutation',
  id: 'DeleteMutation',
  document: 'mutation DeleteMutation($id: ID!) { deleteComment(id: $id) }',
  typenames: [],
  entities: { Comment: { keys: ['id'], fields: [] } },
};

/** A parent that reads another list of the issue next to page one of the feed. */
export const withListQuery = query(
  'IssueWithListQuery',
  `query IssueWithListQuery($id: ID!) { issue(id: $id) { __typename id title list_k: list(limit: 2, offset: 0) { __typename id body } comments_k: comments(after: null, first: 2) ${CONNECTION} } }`,
);

/**
 * A feed whose entity has no key lookup the compiler could use (no `node(id:)`, no config, no
 * `refetchFrom`): its own pages operation is never sent (the compiler emits it without a
 * document), and each query that selects its page one carries a route to it, with a pages
 * operation that walks the same path (`derivedRoutes` in the compiler's operation-link.ts).
 */
export const derivedFeed = {
  kind: 'query',
  name: 'Comments_feedPagesQuery',
  feed: { path: [], keys: ['id'], type: 'Issue', via: 'path' },
} as unknown as OperationArtifact;
const derivedPages = (name: string, path: string, field: string, variables: string) =>
  query(
    name,
    `query ${name}($after: String${variables}) { ${path} { __typename id comments_k: comments(after: $after, first: 2) ${CONNECTION} } }`,
    { feed: { path: [field], keys: ['id'], type: 'Issue', via: 'path' } },
  );
const derivedIssuePages = derivedPages(
  'DerivedIssue_Comments_feedPagesQuery',
  'issue_k: issue(id: $id_)',
  'issue_k',
  ', $id_: ID!',
);
export const derivedIssue = query(
  'DerivedIssueQuery',
  `query DerivedIssueQuery($id: ID!) { issue_k: issue(id: $id) { __typename id title comments_k: comments(after: null, first: 2) ${CONNECTION} } }`,
  { routes: [{ feed: derivedFeed.name, path: ['issue_k'], bind: { id_: 'id' }, pages: derivedIssuePages }] },
);
/** Two places of the feed in one query, with different arguments: a route each. */
const leftPages = derivedPages('Pair_1_Comments_feedPagesQuery', 'left: issue(id: $left)', 'left', ', $left: ID!');
const rightPages = derivedPages('Pair_2_Comments_feedPagesQuery', 'right: issue(id: $right)', 'right', ', $right: ID!');
export const pairQuery = query(
  'PairQuery',
  `query PairQuery($left: ID!, $right: ID!) { left: issue(id: $left) { __typename id title comments_k: comments(after: null, first: 2) ${CONNECTION} } ` +
    `right: issue(id: $right) { __typename id title comments_k: comments(after: null, first: 2) ${CONNECTION} } }`,
  {
    routes: [
      { feed: derivedFeed.name, path: ['left'], bind: { left: 'left' }, pages: leftPages },
      { feed: derivedFeed.name, path: ['right'], bind: { right: 'right' }, pages: rightPages },
    ],
  },
);
/** A relation that moves: `current` is whichever issue the server says now. */
const currentPages = derivedPages('Current_Comments_feedPagesQuery', 'current', 'current', '');
export const currentQuery = query(
  'CurrentQuery',
  `query CurrentQuery { current { __typename id title comments_k: comments(after: null, first: 2) ${CONNECTION} } }`,
  { routes: [{ feed: derivedFeed.name, path: ['current'], bind: {}, pages: currentPages }] },
);

export interface Connection {
  edges: { cursor: string; node: Comment }[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The nested feeds' operations for the mirrored list (see mirror.ts): `history`, `tail`, `rootHistory`. */
export const mirrorNested = mirrorWith([
  [
    /(\b\w+: )?comments\(after: ([^,)]+), first: (\w+)\)/g,
    (alias, after, first) => `${alias ?? 'comments: '}history(before: ${after}, last: ${first})`,
  ],
  [
    /(\b\w+: )?list\(limit: (\w+), offset: ([^,)]+)\)/g,
    (alias, limit, offset) => `${alias ?? 'list: '}tail(limit: ${limit}, skip: ${offset})`,
  ],
  [
    /(\b\w+: )?rootComments\(id: (\$\w+), first: (\w+), after: ([^,)]+)\)/g,
    (alias, id, first, after) => `${alias ?? 'rootComments: '}rootHistory(id: ${id}, last: ${first}, before: ${after})`,
  ],
]);
