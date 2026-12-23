import { startQuery, type Todo } from '../graphql';

// Arguments spread into a function of the project from a list the compiler cannot read (a `let`, a parameter, an item of a
// list): which parameter each item fills is not known, so what the function reads of the schema data in it is not fetched
// (TACTIQL1007). Each was silent: the query selected only the todo's key.

function spreadUnread(todo: Todo) {
  return todo.text;
}

class SpreadView {
  text: string;
  constructor(todo: Todo) {
    this.text = todo.text;
  }
}

export function SpreadLet() {
  const todo = startQuery().todo({ id: '1' })!;
  let args = [todo] as const;
  args = [todo] as const;
  return <p>{spreadUnread(...args)}</p>;
}

export function SpreadItem() {
  const todo = startQuery().todo({ id: '1' })!;
  const lists = [[todo] as const];
  return <ul>{lists.map((args) => <li key={args[0].id}>{spreadUnread(...args)}</li>)}</ul>;
}

export function SpreadRest() {
  const todo = startQuery().todo({ id: '1' })!;
  const pass = (...rest: [Todo]) => spreadUnread(...rest);
  return <p>{pass(todo)}</p>;
}

export function SpreadProp({ args }: { args: readonly [Todo] }) {
  return <p>{spreadUnread(...args)}</p>;
}

export function SpreadPropPage() {
  const todo = startQuery().todo({ id: '1' })!;
  return <SpreadProp args={[todo]} />;
}

export function SpreadNew() {
  const todo = startQuery().todo({ id: '1' })!;
  let args = [todo] as const;
  args = [todo] as const;
  return <p>{new SpreadView(...args).text}</p>;
}
