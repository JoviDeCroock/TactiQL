/**
 * The artifacts, types and helpers the cache scenarios share (`suite.ts` and its parts): the queries,
 * mutations and subscription the compiler would write for the server of `../optimistic.ts`, and the
 * mirrored feed of the `{ previous }` direction.
 */
import { subscriptionExchange } from '@urql/core';
import type { OperationArtifact } from '../../src/index.ts';
import { mirrorWith } from '../mirror.ts';
import { query } from '../optimistic.ts';

export interface Todo {
  id: string;
  done: boolean;
}

export interface Connection {
  edges: { cursor: string; node: Todo }[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

/** What the compiler lists for a result's todos: the key, and the fields other queries read. */
const TODO = { Todo: { keys: ['id'], fields: ['done'] } } as const;

export const todosQuery = query(
  'TodosQuery',
  'query TodosQuery($limit: Int) { todos(limit: $limit) { __typename id done } }',
);
export const firstQuery = query(
  'FirstQuery',
  'query FirstQuery($limit: Int) { todos(limit: $limit) { __typename id done } }',
);
export const boundedQuery = query(
  'BoundedQuery',
  'query BoundedQuery($first: Int, $limit: Int) { todos(first: $first, limit: $limit) { __typename id done } }',
);
export const authorsQuery = query(
  'AuthorsQuery',
  'query AuthorsQuery($limit: Int) { todos(limit: $limit) { __typename id done author { __typename id name } } }',
);
export const feedQuery: OperationArtifact = {
  ...query(
    'Feed_feedPagesQuery',
    'query Feed_feedPagesQuery($first: Int!, $after: String) { todoPages(first: $first, after: $after) { __typename ' +
      'edges { __typename cursor node { __typename id done } } pageInfo { __typename hasNextPage endCursor } } }',
  ),
  keys: { Todo: ['id'] },
};

export const artifact = (name: string, document: string, more: Partial<OperationArtifact>): OperationArtifact => ({
  kind: 'mutation',
  name,
  id: name,
  document,
  ...more,
});

/** `mutation.setDone({ id, done })`: its result patches every query that shows the todo. */
export const setDone = artifact(
  'SetDoneResult',
  'mutation SetDoneResult($id: ID!, $done: Boolean!) { setDone(id: $id, done: $done) { __typename id done } }',
  { typenames: ['Todo'], entities: TODO },
);
/** The same, with `optimistic: { id, done }`. */
export const setDoneOptimistic = artifact(
  'SetDoneOptimistic',
  'mutation SetDoneOptimistic($id: ID!, $done: Boolean!) { setDone(id: $id, done: $done) { __typename id done } }',
  { typenames: ['Todo'], entities: TODO, optimistic: { keys: { Todo: ['id'] } } },
);
/** `mutation.saveTodo(args, { optimistic: { todo: { id, done } } })`: a payload wrapper without key fields. */
export const saveTodo = artifact(
  'SaveMutation',
  'mutation SaveMutation($id: ID!, $done: Boolean!, $other: ID) { saveTodo(id: $id, done: $done, other: $other) { __typename todo { __typename id done } } }',
  {
    typenames: ['SavePayload', 'Todo'],
    entities: TODO,
    optimistic: { keys: {}, fields: { todo: { keys: { Todo: ['id'] } } } },
  },
);
/** `mutation.archive({ id }, { optimistic: { __typename: 'Todo', id, done: true } })`: a scalar result, a typed patch. */
export const archive = artifact('ArchiveMutation', 'mutation ArchiveMutation($id: ID!) { archive(id: $id) }', {
  optimistic: { keys: {}, typed: { Todo: { keys: { Todo: ['id'] } } } },
});
/** The same without an optimistic value. */
export const archivePlain = artifact('ArchivePlain', 'mutation ArchivePlain($id: ID!) { archive(id: $id) }', {});
/** `mutation.deleteTodo({ id }, { remove })`. */
export const deleteTodo = artifact('DeleteMutation', 'mutation DeleteMutation($id: ID!) { deleteTodo(id: $id) }', {
  entities: { Todo: { keys: ['id'], fields: [] } },
});
/** `mutation.addTodo({ text }, { insert })`. */
/** The feed's pages with the lists the compiler writes: its items are a list, paged by `first` and `after`. */
export const feedRuled: OperationArtifact = { ...feedQuery, open: ['[Todo]'], pagedBy: ['after', 'first'] };
/** The same, as if its field took `done` too (`todoPages(first:, after:, done:)`): a filter by it. */
export const feedByDone: OperationArtifact = { ...feedRuled, pagedBy: ['after', 'done', 'first'] };
/** The todos query with the lists the compiler writes, its definition declaring `stableUnder: ['done']`. */
export const listRuled: OperationArtifact = {
  ...query('ListQuery', 'query ListQuery($limit: Int) { todos(limit: $limit) { __typename id done } }'),
  open: ['[Todo]'],
};
export const listStable: OperationArtifact = { ...listRuled, pagedBy: ['limit'], stableUnder: ['done'] };
/** The same, as if its field took `done` too (`todos(limit:, done:)`): a filter by it. */
export const listByDone: OperationArtifact = { ...listStable, pagedBy: ['done', 'limit'] };
/** `mutation.rename({ id, text })`: its result carries the todo's text, which the feed does not show. */
export const rename = artifact(
  'RenameMutation',
  'mutation RenameMutation($id: ID!, $text: String!) { rename(id: $id, text: $text) { __typename id done text } }',
  {
    typenames: ['Todo'],
    entities: { Todo: { keys: ['id'], fields: ['done', 'text'] } },
  },
);
/** `mutation.setDone({ id, done })` selecting only the todo's id: it changes the todo and says nothing of how. */
export const setDoneKeyOnly = artifact(
  'SetDoneKeyOnly',
  'mutation SetDoneKeyOnly($id: ID!, $done: Boolean!) { setDone(id: $id, done: $done) { __typename id } }',
  {
    typenames: ['Todo'],
    entities: { Todo: { keys: ['id'], fields: [] } },
  },
);
/** One todo by id, with the lists the compiler writes: what it reads of the todo. */
export const todoQuery: OperationArtifact = {
  ...query('TodoQuery', 'query TodoQuery($id: ID!) { todo(id: $id) { __typename id done } }'),
  reads: { Todo: ['done'] },
};
export const addTodo = artifact(
  'AddMutation',
  'mutation AddMutation($text: String!) { addTodo(text: $text) { __typename id done } }',
  {
    typenames: ['Todo'],
    entities: TODO,
  },
);
export const changed: OperationArtifact = {
  kind: 'subscription',
  name: 'ChangedSubscription',
  id: 'ChangedSubscription',
  document: 'subscription ChangedSubscription { todoChanged { __typename id done } }',
  typenames: ['Todo'],
  entities: TODO,
};

export type Mutate = (
  artifact: OperationArtifact,
  field: string,
  variables: object,
  options?: object,
) => Promise<unknown>;
export type Subscribe = (
  artifact: OperationArtifact,
  field: string,
  variables: object,
  reducer?: unknown,
  options?: object,
) => unknown;

/** A subscription transport the test pushes events through. */
export function events() {
  const sinks: { next(value: unknown): void }[] = [];
  const exchange = subscriptionExchange({
    forwardSubscription: () => ({
      subscribe(sink: { next(value: unknown): void }) {
        sinks.push(sink);
        return { unsubscribe: () => void sinks.splice(sinks.indexOf(sink), 1) };
      },
    }),
  });
  return {
    exchange,
    push: (todo: Todo) =>
      sinks.forEach((sink) => sink.next({ data: { todoChanged: { __typename: 'Todo', ...todo } } })),
    sinks,
  };
}

/** The feed's operation for the mirrored list (`todoHistory`), keeping the forward one's response key and variable names (see mirror.ts). */
export const mirrorFeed = mirrorWith([
  [/todoPages\(first: \$first, after: \$after/g, () => 'todoPages: todoHistory(last: $first, before: $after'],
]);
/** What a feed test's body names: the feed component. */
export const FEED_TEST = /\bFeed\b/;
