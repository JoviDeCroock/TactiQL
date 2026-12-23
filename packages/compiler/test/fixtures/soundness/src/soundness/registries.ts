import { startQuery, type Todo } from '../graphql';
import { sharedCells, sharedColumns } from './registryCells';

// Functions held in a list or an object written out, called with data however the call
// reaches them: what each function the call may run reads is selected.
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
  done: (todo: Todo) => todo.done,
};
const methodColumns: Column[] = [
  { title: 'Text', cell(todo) { return todo.text; } },
  { title: 'Done', cell(todo) { return todo.done; } },
];

function renderCell(cell: (todo: Todo) => unknown, todo: Todo) {
  return cell(todo);
}

export function Destructured() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return columns.map(({ cell }) => cell(todo));
}

export function Alias() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return columns.map((column) => {
    const render = column.cell;
    return render(todo);
  });
}

export function Index() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const out: unknown[] = [];
  for (let i = 0; i < columns.length; i++) out.push(columns[i]!.cell(todo));
  return out;
}

export function LiteralIndex() {
  return columns[1]!.cell(startQuery().todos({ limit: 1 })[0]!);
}

export function ComputedKey(key: keyof typeof cells) {
  return cells[key](startQuery().todos({ limit: 1 })[0]!);
}

export function Keys(keys: (keyof typeof cells)[]) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return keys.map((key) => cells[key](todo));
}

export function Values() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return Object.values(cells).map((cell) => cell(todo));
}

export function Entries() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return Object.entries(cells).map(([key, cell]) => `${key}=${cell(todo)}`);
}

export function EntriesLoop() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const out: unknown[] = [];
  for (const [, cell] of Object.entries(cells)) out.push(cell(todo));
  return out;
}

export function MappedOut() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const picked = columns.map((column) => column.cell);
  return picked.map((cell) => cell(todo));
}

export function Remapped() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const withIds = columns.map((column) => ({ ...column, id: column.title }));
  return withIds.map((column) => column.cell(todo));
}

export function Filtered(hide: string) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return columns.filter((column) => column.title !== hide).slice(0, 5).map((column) => column.cell(todo));
}

export function Found(title: string) {
  return columns.find((column) => column.title === title)?.cell(startQuery().todos({ limit: 1 })[0]!);
}

export function Helper() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return columns.map((column) => renderCell(column.cell, todo));
}

export function Optional() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return columns.map((column) => column.cell?.(todo));
}

export function DestructuredLoop() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const out: unknown[] = [];
  for (const { cell } of columns) out.push(cell(todo));
  return out;
}

export function FirstOf() {
  const [head] = columns;
  return head!.cell(startQuery().todos({ limit: 1 })[0]!);
}

export function Conditional(short: boolean) {
  return (short ? cells.done : cells.author)(startQuery().todos({ limit: 1 })[0]!);
}

export function Methods() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return methodColumns.map((column) => column.cell(todo));
}

export function SpreadInto() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return [...columns, { title: 'Done', cell: (t: Todo) => t.done }].map((column) => column.cell(todo));
}

export function Imported(key: keyof typeof sharedCells) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return [sharedCells[key](todo), ...Object.values(sharedCells).map((cell) => cell(todo)), ...sharedColumns.map(({ cell }) => cell(todo))];
}

// What a function of the project returns, when it is a function of the object: each it may return.
function pickCell(key: keyof typeof cells) {
  return cells[key];
}
export function Returned(key: keyof typeof cells) {
  return pickCell(key)(startQuery().todos({ limit: 1 })[0]!);
}

// A tuple of functions written out, called by an index typed as some of its positions: each it may be.
function tupleText(todo: Todo) {
  return todo.text;
}
function tupleAuthor(todo: Todo) {
  return todo.author?.name;
}
const tupleCells = [tupleText, tupleAuthor] as const;
export function TupleIndex(i: 0 | 1) {
  return tupleCells[i](startQuery().todos({ limit: 1 })[0]!);
}
