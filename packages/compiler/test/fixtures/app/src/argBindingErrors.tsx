import { startQuery, type Todo } from './graphql';

function Page({ todo, n }: { todo: Todo; n?: number }) {
  return todo.comments({ first: n }).length;
}

export function ComputedKey() {
  const todo = startQuery().todo({ id: '1' });
  return todo && Page({ todo, n: 1, ['n' + '']: 2 });
}

export function Reassigned() {
  let first = 1;
  const todo = startQuery().todo({ id: '1' });
  first = 2;
  return todo && <Page todo={todo} n={first} />;
}

function Mutating(todo: Todo, options: { first: number }) {
  const alias = options;
  alias.first = 10;
  return todo.comments({ first: options.first });
}

export function Mutated() {
  const todo = startQuery().todo({ id: '1' });
  return todo && Mutating(todo, { first: 1 });
}
