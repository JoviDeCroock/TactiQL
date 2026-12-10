import { startMutation, startPages, temporaryId, type Todo } from './graphql';

// A feed of todos, two to a page, and the calls that change it: the test loads its second
// page (`more`) before a mutation, and an insert and a remove go to it.
export function Feed({ out }: { out: Record<string, unknown> }) {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
  );
  const mutation = startMutation();
  const todos: Todo[] = feed.pages.flatMap((page) => page.edges.map((edge) => edge.node));
  out.more = () => feed.loadMore();
  out.insertIntoFeed = () => mutation.addTodo({ text: 'fed' }, { insert: { into: feed, value: { id: temporaryId(), text: 'fed', done: false } } });
  out.removeFromFeed = () => mutation.deleteTodo({ id: 't1' }, { remove: { from: feed, value: todos[0]! } });
  return todos.map((todo) => `${todo.text}:${todo.done ? 'x' : 'o'}`).join(' ');
}
