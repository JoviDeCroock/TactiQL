import { startQuery, type Todo } from '../graphql';

// Functions a call may run whose parameter is typed by what it reads (a structural type, or a
// type parameter constrained by one): the fields that type names are selected where the call
// passes the data, as for a direct call, however the function is reached.
interface Presenter {
  present(todo: Todo): unknown;
}
class DonePresenter implements Presenter {
  present(item: { done: boolean }) {
    return item.done;
  }
}
function presentFirst(presenter: Presenter) {
  return presenter.present(startQuery().todos({ limit: 1 })[0]!);
}
export function ThroughInterface() {
  return presentFirst(new DonePresenter());
}

const tagsPresenter: Presenter = { present: (item: { text: string }) => item.text.length };
function presentSecond(presenter: Presenter) {
  return presenter.present(startQuery().todos({ limit: 2 })[1]!);
}
export function ObjectLiteral() {
  return presentSecond(tagsPresenter);
}

abstract class Cell<Row> {
  abstract cellOf(row: Row): unknown;
}
class DoneCell<Row extends { done: boolean }> extends Cell<Row> {
  cellOf(row: Row) {
    return row.done;
  }
}
function table(column: Cell<Todo>) {
  return startQuery().todos({ limit: 3 }).map((todo) => column.cellOf(todo));
}
export function GenericImplementation() {
  return table(new DoneCell<Todo>());
}

interface Column<Row> {
  title: string;
  cell: (row: Row) => unknown;
}
const doneCell = (row: { done: boolean }) => row.done;
const columns: Column<Todo>[] = [{ title: 'Text', cell: (todo) => todo.text }, { title: 'Done', cell: doneCell }];
export function Registry() {
  return startQuery().todos({ limit: 1 }).map((todo) => columns.map((column) => column.cell(todo)));
}

function each(todos: readonly Todo[], visit: (todo: Todo) => unknown) {
  return todos.map((todo) => visit(todo));
}
export function CallbackNamed() {
  return each(startQuery().todos({ limit: 1 }), doneCell);
}
export function CallbackInline() {
  return each(startQuery().todos({ limit: 1 }), (row: { done: boolean }) => row.done);
}

export function Direct() {
  return new DonePresenter().present(startQuery().todos({ limit: 1 })[0]!);
}
