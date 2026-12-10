import { startQuery, type Todo } from '../graphql';

// Classes that keep functions or data in fields to use later: errors that say what to write (F08; see classMemberAdvice.ts).
class GenericTable<Row> {
  columns: { cell: (row: Row) => unknown }[];
  constructor(columns: { cell: (row: Row) => unknown }[]) {
    this.columns = columns;
  }
  render(rows: readonly Row[]) {
    return rows.map((row) => this.columns.map((column) => column.cell(row)));
  }
}
export function GenericClass() {
  const table = new GenericTable<Todo>([{ cell: (todo) => todo.text }, { cell: (todo) => todo.done }]);
  return table.render(startQuery().todos({ limit: 1 }));
}

class TodoViewModel {
  todo: Todo;
  constructor(todo: Todo) {
    this.todo = todo;
  }
  get title() {
    return this.todo.text;
  }
}
export function ViewModel() {
  return new TodoViewModel(startQuery().todos({ limit: 1 })[0]!).title;
}
