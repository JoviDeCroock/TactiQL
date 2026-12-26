import { startPages, startQuery, type Todo } from '../graphql';

export function Author({ todo }: { todo: Todo }) {
  const more = startQuery(todo);
  return <span>{more.author.name}</span>;
}

/** A row of a feed renders a component that reads its todo again. */
export function Feed() {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.text}<Author todo={edge.node} /></li>)}</ul>;
}

/** A row of a list, with no guard: a request per row. */
export function List() {
  const todos = startQuery().todos;
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}<Author todo={todo} /></li>)}</ul>;
}

/** A guard on query data: a row asks only when the todo is done. */
export function DoneOnly() {
  const todos = startQuery().todos;
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}{todo.done && <Author todo={todo} />}</li>)}</ul>;
}

/** Not in a list: one request when it mounts. */
export function One({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return todo && <Author todo={todo} />;
}

/** A request per row, kept on purpose. */
export function Ignored() {
  const todos = startQuery().todos;
  return <ul>{todos.map((todo) => <li key={todo.id}>
    {/* tactiql-ignore TACTIQL1349: each row loads on its own */}
    <Author todo={todo} />
  </li>)}</ul>;
}
