import { startQuery, type Todo } from '../graphql';
import { todoColumns } from './columns';

interface SortedColumn {
  title: string;
  cell(todo: Todo): string;
  sortKey?(todo: Todo): string;
}

// Cells written as methods: a fragment each, numbered, as for arrow functions.
const methodColumns: SortedColumn[] = [
  { title: 'Text', cell(todo) { return todo.text; }, sortKey(todo) { return todo.text; } },
  { title: 'Done', cell(todo) { return String(todo.done); }, sortKey(todo) { return todo.author?.name ?? ''; } },
];

export function MethodTable() {
  return startQuery().todos({ limit: 2 }).map((todo) => <tr key={todo.id}>{methodColumns.map((column) => <td key={column.title}>{column.cell(todo)}</td>)}</tr>);
}

// An item picked by index, here or kept in a const: what each item it may be reads.
export function Sorted() {
  const todos = startQuery().todos({ limit: 3 });
  const first = methodColumns[0]!;
  const sorted = [...todos].sort((a, b) => (first.sortKey?.(a) ?? '').localeCompare(first.sortKey?.(b) ?? ''));
  return sorted.map((todo) => <p key={todo.id}>{todoColumns[0]!.cell(todo)}</p>);
}

// Another module's columns, re-mapped with an id first.
export function Remapped() {
  const withIds = todoColumns.map((column) => ({ ...column, id: column.title }));
  return startQuery().todos({ limit: 4 }).map((todo) => <tr key={todo.id}>{withIds.map((column) => <td key={column.id}>{column.cell(todo)}</td>)}</tr>);
}
