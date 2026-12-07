import { useContext } from 'react';
import { startPages, startQuery, type Todo, type User } from '../../graphql';
import { Density, shown, SIZES } from './settings';

// A component that receives data passes a value every query can compute on as a child's
// argument prop: each query computes it where it starts, as when the child reads it.
function Avatar({ user, size }: { user: User; size: number }) {
  return <img src={user.avatar({ size }) ?? ''} />;
}
function Comments({ todo, first }: { todo: Todo; first: number }) {
  return <i>{todo.comments({ first }).length}</i>;
}
function Named({ user, show }: { user: User; show: boolean }) {
  return <b>{show && user.name}</b>;
}
function AuthorTodos({ author, first }: { author: User; first: number }) {
  const feed = startPages(author, (author, after: string | null = null) => author.todoPages({ first, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));
  return <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.cursor}>{edge.node.text}</li>)}</ul>;
}

function Row({ todo }: { todo: Todo }) {
  const density = useContext(Density);
  return (
    <div>
      <Comments todo={todo} first={density === 'compact' ? 1 : 3} />
      {todo.author && <Avatar user={todo.author} size={SIZES.avatar} />}
      {todo.author && <Named user={todo.author} show={shown.value} />}
      {todo.author && <AuthorTodos author={todo.author} first={SIZES.page} />}
    </div>
  );
}
export function Rows() {
  return startQuery().todos({ limit: 2 }).map((todo) => <Row key={todo.id} todo={todo} />);
}

// Passed on twice: the middle component passes on what it was given as a prop, from a value every query computes.
function Middle({ user, size }: { user: User; size: number }) {
  return <Avatar user={user} size={size} />;
}
function Outer({ todo }: { todo: Todo }) {
  return todo.author && <Middle user={todo.author} size={SIZES.avatar + 8} />;
}
export function Twice() {
  const todo = startQuery().todo({ id: 't1' });
  return todo && <Outer todo={todo} />;
}
