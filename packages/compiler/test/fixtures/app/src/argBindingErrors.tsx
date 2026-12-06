import { startQuery, type Todo } from './graphql';

function Page({ todo, n }: { todo: Todo; n?: number }) {
  return todo.comments({ first: n }).length;
}

export function ComputedKey() {
  const todo = startQuery().todo({ id: '1' });
  return todo && Page({ todo, n: 1, ['n' + '']: 2 });
}
