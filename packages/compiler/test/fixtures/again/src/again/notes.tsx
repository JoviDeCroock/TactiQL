import { startQuery, type Board, type Todo } from '../graphql';

export function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 3 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

export function Title({ board }: { board: Board }) {
  return <h2>{board.title}</h2>;
}

/** Guards on query data around components: TACTIQL1342 names startQuery(todo), or the config line for Board. */
export function Rows() {
  const todos = startQuery().todos;
  return <ul>{todos.map((todo) => <li key={todo.id}>
    {todo.done && <Comments todo={todo} />}
    {todo.done && <Title board={todo.board} />}
  </li>)}</ul>;
}
