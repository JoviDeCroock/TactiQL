import { startQuery, type Comment } from '../graphql';

// A narrow key: the fields it names.
export function Narrow({ k }: { k: 'text' | 'done' }) {
  const query = startQuery();
  const todo = query.todo({ id: '1' });
  return todo && <span>{String(todo[k])}</span>;
}

// A wide key: every field of Comment, its author whole.
export function Wide({ k }: { k: keyof Comment }) {
  const query = startQuery();
  const todo = query.todo({ id: '1' });
  return todo && <ul>{todo.comments({ first: 3 }).map((comment) => <li key={comment.id}>{String(comment[k])}</li>)}</ul>;
}

// Taken apart by a computed name: the same keys.
export function Taken({ k }: { k: keyof Comment }) {
  const query = startQuery();
  const todo = query.todo({ id: '1' });
  return todo && <ul>{todo.comments({ first: 3 }).map((comment) => {
    const { [k]: value } = comment;
    return <li key={comment.id}>{String(value)}</li>;
  })}</ul>;
}

// A key typed keyof that every call passes one name for: the type decides (each name it allows), so it is said too.
function by(key: keyof Comment) {
  return (comment: Comment) => String(comment[key]);
}
const body = by('body');

export function Passed() {
  const query = startQuery();
  const todo = query.todo({ id: '1' });
  return todo && <ul>{todo.comments({ first: 3 }).map((comment) => <li key={comment.id}>{body(comment)}</li>)}</ul>;
}

// Many scalars, no object or list.
export function Scalars({ k }: { k: 'id' | 'text' | 'done' | '__typename' }) {
  const query = startQuery();
  const todo = query.todo({ id: '1' });
  return todo && <span>{String(todo[k])}</span>;
}
