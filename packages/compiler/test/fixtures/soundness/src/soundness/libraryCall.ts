import { columnsOf, renderTable } from 'table-call';
import { startQuery, type Todo } from '../graphql';

// A table drawn by a call, given the rows whole: a column's function written in the call is followed; columns a call
// makes hold functions the compiler cannot see, which read the rows where the library calls them.
export function CallInline() {
  return renderTable({ rows: startQuery().todos({ limit: 2 }), columns: [{ title: 'Text', cell: (todo) => todo.text }] });
}

export function CallMade() {
  return renderTable({ rows: startQuery().todos({ limit: 2 }), columns: columnsOf<Todo>() });
}
