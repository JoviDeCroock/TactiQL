/**
 * The artifacts of the `<Later>` scenarios (`later/`): the queries with parts the compiler writes for
 * the server of `incremental.ts`, which other tests of `<Later>` use too.
 */
import type { OperationArtifact } from '../src/index.ts';
// Loading src/testing.ts installs every feature, as this module did before its scenarios moved out: test files that import only it rely on that.
import '../src/testing.ts';

export const todoPage: OperationArtifact = {
  kind: 'query',
  id: 'todo-page',
  name: 'TodoPageQuery',
  document: `query TodoPageQuery($id: ID!) { viewer { __typename id name } todo(id: $id) { __typename id text ...Comments_todo @defer(label: "TodoPage_Comments") } }
    fragment Comments_todo on Todo { comments(first: 20) { __typename body id } id }`,
  parts: [{ label: 'TodoPage_Comments', fragment: 'Comments_todo', path: ['todo'] }],
};

/** The page's note, deferred: a nullable field of a part (a resolver that throws gives null and an error). */
export const notePage: OperationArtifact = {
  kind: 'query',
  id: 'note-page',
  name: 'NotePageQuery',
  document: `query NotePageQuery($id: ID!) { todo(id: $id) { __typename id text ...Note_todo @defer(label: "NotePage_Note") } }
    fragment Note_todo on Todo { note id }`,
  parts: [{ label: 'NotePage_Note', fragment: 'Note_todo', path: ['todo'] }],
};

/** Two parts on one object, each in a `<Later>` of its own: the comments and the note. */
export const twoParts: OperationArtifact = {
  kind: 'query',
  id: 'two-parts',
  name: 'TwoPartsQuery',
  document: `query TwoPartsQuery($id: ID!) { todo(id: $id) { __typename id text ...Comments_todo @defer(label: "Two_Comments") ...Note_todo @defer(label: "Two_Note") } }
    fragment Comments_todo on Todo { comments(first: 20) { __typename body id } id }
    fragment Note_todo on Todo { note id }`,
  parts: [
    { label: 'Two_Comments', fragment: 'Comments_todo', path: ['todo'] },
    { label: 'Two_Note', fragment: 'Note_todo', path: ['todo'] },
  ],
};

/**
 * A part's retry as the compiler writes it with `refetch: { Todo: 'todo' }` in the config: the part's
 * fragment on its object, asked by `todo(id:)` with the object's key (see compiler/src/link/later.ts).
 */
const retryOf = (
  label: string,
  fragment: string,
  selection: string,
): NonNullable<OperationArtifact['parts']>[number]['retry'] => ({
  name: `${label}_retry`,
  id: `${label}_retry`,
  document: `query ${label}_retry($key_id: ID!) { todo(id: $key_id) { __typename ... on Todo { id } ...${fragment} @defer(label: "${label}") } }
    fragment ${fragment} on Todo { ${selection} }`,
  by: 'todo',
  keys: { key_id: 'id' },
  variables: [],
});

/** The page's query, its part asked alone by a `<Later>`'s retry. */
export const todoPageAlone: OperationArtifact = {
  ...todoPage,
  id: 'todo-page-alone',
  parts: [
    {
      label: 'TodoPage_Comments',
      fragment: 'Comments_todo',
      path: ['todo'],
      retry: retryOf('TodoPage_Comments', 'Comments_todo', 'comments(first: 20) { __typename body id } id'),
    },
  ],
};

/** Two parts on one object, each asked alone by its `<Later>`'s retry. */
export const twoPartsAlone: OperationArtifact = {
  ...twoParts,
  id: 'two-parts-alone',
  parts: [
    {
      label: 'Two_Comments',
      fragment: 'Comments_todo',
      path: ['todo'],
      retry: retryOf('Two_Comments', 'Comments_todo', 'comments(first: 20) { __typename body id } id'),
    },
    { label: 'Two_Note', fragment: 'Note_todo', path: ['todo'], retry: retryOf('Two_Note', 'Note_todo', 'note id') },
  ],
};

/** `startPages((query, offset = 0) => query.todoList({ offset, limit: 1 }), ...)`, each row's comments in a `<Later>`. */
export const todoFeed: OperationArtifact = {
  kind: 'query',
  id: 'todo-feed',
  name: 'TodoFeed_todoListPagesQuery',
  document: `query TodoFeed_todoListPagesQuery($offset: Int!, $limit: Int!) { todoList(offset: $offset, limit: $limit) { __typename id text ...Comments_todo @defer(label: "TodoFeed_Row_Comments") } }
    fragment Comments_todo on Todo { comments(first: 20) { __typename body id } id }`,
  parts: [{ label: 'TodoFeed_Row_Comments', fragment: 'Comments_todo', path: ['todoList', '*'] }],
};

/** A list (not a feed) whose rows each have a part. */
export const todosPage: OperationArtifact = {
  kind: 'query',
  id: 'todos-page',
  name: 'TodosPageQuery',
  document: `query TodosPageQuery { todos { __typename id text ...Comments_todo @defer(label: "Todos_Row_Comments") } }
    fragment Comments_todo on Todo { comments(first: 20) { __typename body id } id }`,
  parts: [{ label: 'Todos_Row_Comments', fragment: 'Comments_todo', path: ['todos', '*'] }],
};

/** The caches every scenario runs behind (Graphcache: see its own scenarios below). */
export const CACHES = ['document cache', 'no cache'] as const;

/** A task: what was queued before it ran. */
export const task = () => new Promise((resolve) => setTimeout(resolve, 0));
