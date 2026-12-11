import { Later, startQuery, type Node, type Todo } from '../graphql';

/** startQuery(object) of an interface, through a hook, with a <Later> inside, twice in one component, and in rows given by a spread (QA12). */
function InterfaceDetails({ item }: { item: Node }) {
  const more = startQuery(item);
  return <p>{more.id}</p>;
}

function Title({ todo }: { todo: Todo }) {
  return <p>{todo.text}</p>;
}

function useFresh(todo: Todo) {
  return startQuery(todo);
}

function TodoDetails({ todo }: { todo: Todo }) {
  const more = useFresh(todo);
  return <Later><Title todo={more} /></Later>;
}

function Compare({ first, second }: { first: Todo; second: Todo }) {
  const one = startQuery(first);
  const two = startQuery(second);
  return <p>{one.text} {String(two.done)}</p>;
}

export function Interface() {
  const item = startQuery().node({ id: '1' });
  return item && <InterfaceDetails item={item} />;
}

export function Spread() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <TodoDetails {...{ todo }} />;
}

export function Twice() {
  const query = startQuery();
  const first = query.todo({ id: '1' });
  const second = query.todo({ id: '2' });
  return first && second && <Compare first={first} second={second} />;
}

export function List() {
  const todos = startQuery().todos({ limit: 3 });
  return todos.map((todo) => <TodoDetails {...{ todo }} />);
}

export function DirectList() {
  const todos = startQuery().todos({ limit: 3 });
  return todos.map((todo) => <TodoDetails todo={todo} />);
}
