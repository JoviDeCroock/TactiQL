import { createColumnHelper, getCoreRowModel, useReactTable } from 'tanstack-table-v8';
import { startQuery, type Todo } from '../graphql';

// The fix each diagnostic gives fits the program it is said of (QA20a, C).

// A column helper's rows typed with part of the data's type through an alias of the module: the function handed to the
// helper reads them, and plain rows of that type keep the path (was "pass it as a parameter", which `row` already is).
type PickedRow = Pick<Todo, 'text' | 'author'>;
const picked = createColumnHelper<PickedRow>();
const pickedColumns = [picked.accessor((row) => row.author?.name, { id: 'author' })];
export function FixPickedRows({ row }: { row: PickedRow }) {
  const table = useReactTable({ data: [row], columns: pickedColumns, getCoreRowModel: getCoreRowModel() });
  return table.getRowModel().rows.map((each) => String(each.getValue('author'))).join(',');
}
export function FixPickedRowsScreen() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <FixPickedRows row={todo} />;
}

// JSON.stringify with a replacer, of data that may be null: the call as written, the data a plain object of what the
// replacer names, null where it is null (was `{ id: row.author.id, name: row.author.name }`, a type error).
export function FixStringifyReplacer({ row }: { row: Pick<Todo, 'author'> }) {
  return JSON.stringify(row.author, ['name']);
}

// A property named `value` of the project's own type is no ref: the prop's type is the thing to change (was "keeps its
// value across renders").
type ValueBox = { value: { author: Todo['author'] } };
function FixBoxedValue({ box }: { box: ValueBox }) {
  return String(box.value.author?.name);
}
export function FixBoxedValueScreen() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <FixBoxedValue box={{ value: todo }} />;
}

// An item of a list typed by the project, read in a callback of the list's own method: the list's parameter is the one to
// type (was "pass it as a parameter", which `item` already is).
type ListedItem = { readonly author: Todo['author'] };
function FixListItems({ items }: { items: readonly ListedItem[] }) {
  return items.map((item) => String(item.author?.name)).join(',');
}
export function FixListItemsScreen() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <FixListItems items={[todo]} />;
}
