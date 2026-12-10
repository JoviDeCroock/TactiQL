import { Later, startQuery, type Todo } from '../graphql';

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 3 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

function SlowRow({ todo }: { todo: Todo }) {
  return <div>{todo.text}<Later pending="waiting"><Comments todo={todo} /></Later></div>;
}

// One <Later> site, reached by two objects of one query.
export function Shared() {
  const query = startQuery();
  const first = query.todo({ id: '1' });
  const second = query.todo({ id: '2' });
  return <div>{first && <SlowRow todo={first} />}{second && <SlowRow todo={second} />}</div>;
}

// Three objects, and a list: one part at each.
export function SharedThree() {
  const query = startQuery();
  const first = query.todo({ id: '1' });
  const second = query.todo({ id: '2' });
  return <div>{first && <SlowRow todo={first} />}{second && <SlowRow todo={second} />}{query.todos.map((todo) => <SlowRow key={todo.id} todo={todo} />)}</div>;
}
