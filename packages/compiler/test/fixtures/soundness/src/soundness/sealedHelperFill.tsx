import { columnsOf, type Columns } from 'row-grid';
import { startQuery, type Todo } from '../graphql';

// A helper another module reads (sealedHelperKept.tsx), filled here.
export const exportedHelper: Columns<Todo> = columnsOf<Todo>();

export function FillExported() {
  const todos = startQuery().todos({ limit: 3 });
  exportedHelper.add(...todos);
  return todos.length;
}
