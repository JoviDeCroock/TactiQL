import { startQuery } from '../graphql';
import { DerivedTodos } from './derived';

// A list on the way: the path does not say which board.
export function ListedBoards() {
  return startQuery().boards.map((board) => <DerivedTodos key={board.name} board={board} />);
}

// Under @include: the request may not have read it.
export function MaybeBoard(props: { show: boolean; name: string }) {
  const board = startQuery().board({ name: props.name });
  return board && (props.show ? <DerivedTodos board={board} /> : null);
}

// A type condition before the entity.
export function NodeBoard({ id }: { id: string }) {
  const node = startQuery().node({ id });
  return node?.__typename === 'User' && node.board ? <DerivedTodos board={node.board} /> : null;
}
