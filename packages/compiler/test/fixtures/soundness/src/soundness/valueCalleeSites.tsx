import { startQuery, type Todo } from '../graphql';

// Calls whose callee is a value of two functions (`flag ? a : b`): the checker names the first, and
// two places took it for the one that runs (SOUNDNESS.md, fillsOf and spreadEach).

function addFirst(list: Todo[], first: Todo, second: Todo) {
  list.push(first);
}
function addSecond(list: Todo[], first: Todo, second: Todo) {
  list.push(second);
}

/** What either helper puts in the list is read off its items: `text` of the viewer's todos too. */
export function FillEither({ flag }: { flag: boolean }) {
  const query = startQuery();
  const list: Todo[] = [];
  const add = flag ? addFirst : addSecond;
  add(list, query.todos({ limit: 1 })[0]!, query.viewer!.todos[0]!);
  return <ul>{list.map((todo) => <li>{todo.text}</li>)}</ul>;
}

function showTyped(todo: Todo) {
  return todo.text;
}
function showAny(todo: any) {
  return String(todo.done);
}

/** One of them takes it typed any: NOGQL1160, as when it is called by name. */
export function AnyEither({ flag }: { flag: boolean }) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const show = flag ? showTyped : showAny;
  return <span>{show(todo)}</span>;
}
