import { startQuery, type Board } from '../graphql';

/** Reads only its key from the parent's board: nothing for a guard to save. */
function BoardTitle({ board }: { board: Board }) {
  const more = startQuery(board);
  return <h2>{more.title}</h2>;
}

/** Reads the board itself too: the note says to read it from more. */
function BoardBoth({ board }: { board: Board }) {
  const more = startQuery(board);
  return <h2>{board.title}{more.title}</h2>;
}

export function Boards() {
  const todos = startQuery().todos;
  return <div>{todos.map((todo) => todo.done && <BoardTitle key={todo.id} board={todo.board} />)}</div>;
}

export function BoardsBoth() {
  const todos = startQuery().todos;
  return <div>{todos.map((todo) => todo.done && <BoardBoth key={todo.id} board={todo.board} />)}</div>;
}
