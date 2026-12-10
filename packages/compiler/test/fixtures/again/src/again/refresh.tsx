import { refetch, startQuery, type Todo } from '../graphql';

/** refetch(more) asks the component's own operation again. */
function Refresh({ todo }: { todo: Todo }) {
  const more = startQuery(todo);
  return <button onClick={() => refetch(more)}>{more.text}</button>;
}

/** And the object read from it. */
function RefreshAuthor({ todo }: { todo: Todo }) {
  const more = startQuery(todo);
  const author = more.author;
  return <button onClick={() => refetch(author)}>{author.name}</button>;
}

export function RefreshPage() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <div><Refresh todo={todo} /><RefreshAuthor todo={todo} /></div>;
}
