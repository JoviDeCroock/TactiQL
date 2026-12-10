import { startQuery, type Todo } from '../graphql';

// What the errors of classMemberErrors.ts advise: the data and the functions handed to the same call.
interface AdvisedColumn<Row> {
  cell: (row: Row) => unknown;
}
class AdvisedTable<Row> {
  render(rows: readonly Row[], columns: AdvisedColumn<Row>[]) {
    return rows.map((row) => columns.map((column) => column.cell(row)));
  }
}
const advisedColumns: AdvisedColumn<Todo>[] = [{ cell: (todo) => todo.text }, { cell: (todo) => todo.done }];
export function TableMethod() {
  return new AdvisedTable<Todo>().render(startQuery().todos({ limit: 1 }), advisedColumns);
}

function renderTable<Row>(rows: readonly Row[], columns: AdvisedColumn<Row>[]) {
  return rows.map((row) => columns.map((column) => column.cell(row)));
}
export function TableFunction() {
  return renderTable(startQuery().todos({ limit: 1 }), advisedColumns);
}

class AdvisedViewModel {
  title(todo: Todo) {
    return todo.text;
  }
}
export function ViewModelMethod() {
  return new AdvisedViewModel().title(startQuery().todos({ limit: 1 })[0]!);
}
