import { startQuery, type Board } from '../graphql';

/** Board has no id: asked again by the field the config's refetch names. */
export function BoardTitle({ board }: { board: Board }) {
  const more = startQuery(board);
  return <h1>{more.title}</h1>;
}

export function BoardPage({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return todo && <BoardTitle board={todo.board} />;
}
