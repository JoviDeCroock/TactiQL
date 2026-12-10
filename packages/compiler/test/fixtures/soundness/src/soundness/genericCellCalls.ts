import { startQuery } from '../graphql';
import { cell } from './genericCell';

export function GenericCell() {
  const todos = startQuery().todos({ limit: 2 });
  return todos.map((todo) => `${todo.text}: ${cell(todo, 'done')}`);
}

export function UnionCell(column: 'id' | 'done') {
  return startQuery().todos({ limit: 2 }).map((todo) => cell(todo, column));
}
