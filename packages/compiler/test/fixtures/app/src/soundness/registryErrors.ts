import { startQuery, type Todo } from '../graphql';

// Functions of a list or an object written out, reached where the compiler does not
// follow which of them a call runs: each call with data is an error, never one that
// selects what only some of them read.
interface Column {
  title: string;
  cell: (todo: Todo) => unknown;
}

const columns: Column[] = [
  { title: 'Text', cell: (todo) => todo.text },
  { title: 'Author', cell: (todo) => todo.author?.name },
];
const cells = {
  text: (todo: Todo) => todo.text,
  author: (todo: Todo) => todo.author?.name,
};

function pick(key: keyof typeof cells) {
  return cells[key];
}

function each(list: readonly Column[], visit: (column: Column) => void) {
  for (const column of list) visit(column);
}

export function Called() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return columns.map((column) => column.cell.call(undefined, todo));
}

export function Applied() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return columns.map((column) => column.cell.apply(undefined, [todo]));
}

export function Bound() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return columns.map((column) => column.cell.bind(undefined)(todo));
}

export function Returned(key: keyof typeof cells) {
  return pick(key)(startQuery().todos({ limit: 1 })[0]!);
}

export function InMap() {
  const byKey = new Map(Object.entries(cells));
  return byKey.get('text')!(startQuery().todos({ limit: 1 })[0]!);
}

export function HandedOn() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const out: unknown[] = [];
  each(columns, ({ cell }) => out.push(cell(todo)));
  return out;
}
