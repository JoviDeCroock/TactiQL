import { startQuery } from './graphql';
import { ArgItem } from './ArgItem';
import { ArgProps } from './ArgProps';

export function MissingSize() {
  const query = startQuery();
  return query.todos().map((todo) => <ArgProps todo={todo} withAvatar />);
}

export function RowSize() {
  const query = startQuery();
  return query.todos().map((todo) => <ArgProps todo={todo} size={todo.text.length} withAvatar />);
}

export function Conflict() {
  const query = startQuery();
  const todo = query.todo({ id: '1' });
  return todo && [<ArgItem todo={todo} comments={1} />, <ArgItem todo={todo} comments={2} />];
}

export function SpreadAfter(props: { extra: { comments?: number } }) {
  const query = startQuery();
  const todo = query.todo({ id: '1' });
  return todo && <ArgItem todo={todo} comments={1} {...props.extra} />;
}
