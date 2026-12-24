import { startQuery, type Todo } from '../graphql';

/**
 * A field whose arguments are optional is typed as its value and as a function of the arguments. Taken out of its object it
 * is the value alone: a call of it there would fail at run time, and nothing asks for what it names.
 */
export function ApartInBraces() {
  const { todos } = startQuery();
  return <p>{todos({ limit: 1 }).length}</p>;
}

export function ApartRenamed() {
  const query = startQuery();
  const { todos: every } = query;
  return <p>{every({ limit: 1 })[0]?.text}</p>;
}

export function ApartInConst() {
  const query = startQuery();
  const todos = query.todos;
  return <p>{todos({ limit: 1 }).map((todo) => todo.text)}</p>;
}

function ApartCount({ comments, label }: { comments: Todo['comments']; label: () => string }) {
  return <p>{label()}{comments({ first: 1 }).length}</p>;
}

function ApartProps(props: { comments: Todo['comments']; onOpen: () => void }) {
  props.onOpen();
  return <p>{props.comments({ first: 1 }).length}</p>;
}

export function ApartHanded() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <><ApartCount comments={todo.comments} label={() => todo.text} /><ApartProps comments={todo.comments} onOpen={() => {}} /></>;
}

// A field that can be null, or has an argument it requires, is only a function: said where it is taken out.
export function ApartNeedsCall() {
  const { search } = startQuery();
  return <p>{search({ text: 'a' }).length}</p>;
}

// Taken out and read as the value it is; called on its object, a copy of it included.
export function ApartValue() {
  const { todos } = startQuery();
  return <p>{todos.map((todo) => todo.text)}{todos.length}</p>;
}

export function ApartOnCopy() {
  const query = startQuery();
  const copy = { ...query.todos({ limit: 1 })[0]! };
  return <p>{copy.comments({ first: 2 }).length}{query.todos.length}</p>;
}

// A function's own methods, which the type of the field lets the code call and the value it holds does not have.
export function ApartBound() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <p>{todo.comments.bind(todo)({ first: 2 }).length}{todo.comments.call(todo, { first: 3 }).length}</p>;
}
export function ApartBoundConst() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const load = todo.comments.bind(todo);
  return <p>{load({ first: 2 }).length}</p>;
}
