import { startQuery, type Todo } from '../graphql';

export function fillAll(m: Map<string, Todo[]>) {
  for (const list of m.values()) list.push(startQuery().todo({ id: '3' })!);
}
