import { startQuery, type Todo } from '../graphql';

// A function of the project handed to code out of sight inside a list or object written in
// the call: called with data from anywhere (TACTIQL1018), unless the callee is generic in it,
// when it reads the items passed alongside.
declare function schedule(tasks: { run: (todo: Todo) => void }[]): void;
declare function scheduleEach<T>(items: readonly T[], tasks: { run: (item: T) => unknown }[]): void;
declare function nest(options: { steps: { first: (todo: Todo) => void }[] }): void;

function show(todo: Todo) {
  return todo.text;
}

function note(todo: Todo) {
  return todo.note({ locale: 'en' });
}

export function Scheduled() {
  const todos = startQuery().todos({ limit: 1 });
  schedule([{ run: show }]);
  return todos.length;
}

export function Nested() {
  const todos = startQuery().todos({ limit: 2 });
  nest({ steps: [{ first: show }] });
  return todos.length;
}

export function Generic() {
  const todos = startQuery().todos({ limit: 3 });
  scheduleEach(todos, [{ run: note }]);
  return todos.length;
}
