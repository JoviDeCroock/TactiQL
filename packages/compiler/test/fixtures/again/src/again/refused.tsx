import { startQuery, type Board, type Stats, type Todo } from '../graphql';

/** Board has no node(id:) and the config names no field for it. */
export function BoardTitle({ board }: { board: Board }) {
  const more = startQuery(board);
  return <h1>{more.title}</h1>;
}

/** Stats has no key field. */
export function Count({ stats }: { stats: Stats }) {
  const more = startQuery(stats);
  return <p>{more.count}</p>;
}

/** One call per item: a hook in a loop. */
export function Rows({ todos }: { todos: Todo[] }) {
  return <ul>{todos.map((todo) => {
    const more = startQuery(todo);
    return <li key={todo.id}>{more.author.name}</li>;
  })}</ul>;
}

/** The result's own object again. */
export function Twice({ todo }: { todo: Todo }) {
  const more = startQuery(todo);
  const again = startQuery(more.author);
  return <p>{again.name}</p>;
}

export function Page({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <><BoardTitle board={todo.board} /><Count stats={todo.stats} /><Rows todos={[todo]} /><Twice todo={todo} /></>;
}

declare function pick(todos: readonly Todo[]): Todo;

/** An object the compiler cannot follow. */
export function Picked({ todos }: { todos: Todo[] }) {
  const more = startQuery(pick(todos));
  return <p>{more.text}</p>;
}

export function PickedPage() {
  const todos = startQuery().todos;
  return <Picked todos={todos} />;
}
