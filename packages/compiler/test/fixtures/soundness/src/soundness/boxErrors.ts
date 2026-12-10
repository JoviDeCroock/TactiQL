import { startQuery, type Todo } from '../graphql';

function fill(list: unknown[]) {
  list.push({ text: 'made up' });
}

// A list the code fills and hands to a project function, which may put more into it.
export function Handed() {
  const q = startQuery();
  const list: Todo[] = [];
  list.push(q.todos[0]!);
  fill(list);
  return list[1]!.text;
}
