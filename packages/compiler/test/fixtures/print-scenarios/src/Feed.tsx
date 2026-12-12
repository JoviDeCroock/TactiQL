import { startMutation, startPages, temporaryId, type Todo } from './graphql';

// A feed of todos, two to a page, and the calls that change it: the test loads its second
// page (`more`) before a mutation, and an insert, a remove and patches go to it.
export function Feed({ out }: { out: Record<string, unknown> }) {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
  );
  const mutation = startMutation();
  const todos: Todo[] = feed.pages.flatMap((page) => page.edges.map((edge) => edge.node));
  out.more = () => feed.loadMore();
  out.insertIntoFeed = () => mutation.addTodo({ text: 'fed' }, { insert: { into: feed, value: { id: temporaryId(), text: 'fed', done: false } } });
  out.insertIntoFeedQuiet = () => mutation.addTodo({ text: 'fed' }, { insert: { into: feed, value: { id: temporaryId(), text: 'fed', done: false } }, refetch: false });
  out.removeFromFeed = () => mutation.deleteTodo({ id: 't1' }, { remove: { from: feed, value: todos[0]! } });
  // A patch of a todo a later page shows, and of one the first page shows (patch-during-page.test.ts).
  out.archiveLater = () => mutation.archive({ id: 't3' }, { patch: { __typename: 'Todo', id: 't3', done: true } });
  out.archiveFirst = () => mutation.archive({ id: 't1' }, { patch: { __typename: 'Todo', id: 't1', done: true } });
  return todos.map((todo) => `${todo.text}:${todo.done ? 'x' : 'o'}`).join(' ');
}
