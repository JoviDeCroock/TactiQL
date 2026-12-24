import _, { at, filter, find, get, has, keyBy, map, maxBy, orderBy, pick, sortBy, uniqBy } from 'lodash';
import { get as getEs, groupBy as groupByEs } from 'lodash-es';
import getOne from 'lodash/get';
import { useReactTable, getCoreRowModel } from '@tanstack/react-table';
import { BarChart, Bar } from 'recharts';
import Keyed from 'keyed-search';
import { startQuery, type Todo } from '../graphql';

// A path handed to a library into an object or list the code made around the data (`{ row: todo }`, `[todo]`,
// `todos.map((todo) => ({ row: todo }))`): the path past the members on the way, and past the indexes, names the fields
// the library reads. Each was left out of the query, with nothing said.
export function PathInBox() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get({ row: todo }, 'row.author.name'))}</>;
}

export function PathInBoxList() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get({ row: todo }, ['row', 'text']))}</>;
}

export function PathInBoxHas() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(has({ row: todo }, 'row.tags'))}</>;
}

export function PathInConstBox() {
  const todo = startQuery().todo({ id: '1' })!;
  const box = { row: todo };
  return <>{String(get(box, 'row.author.name'))}</>;
}

export function PathInCastBox() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get({ row: todo } as { row: Todo }, 'row.text'))}</>;
}

export function PathInNestedBox() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get({ outer: { row: todo } }, 'outer.row.done'))}</>;
}

export function PathAtIndex() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get([todo], '0.author.name'))}</>;
}

export function PathAtIndexInBox() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get([{ row: todo }], '0.row.text'))}</>;
}

export function PathInWrapped() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(_.get({ row: todo }, 'row.done'))}</>;
}

export function PathInMethodImport() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(getOne({ row: todo }, 'row.author.name'))}</>;
}

export function PathInEs() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(getEs({ row: todo }, 'row.text'))}</>;
}

export function PathAt() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(at({ row: todo }, ['row.done']))}</>;
}

export function PathPicked() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{JSON.stringify(pick({ row: todo }, ['row.text']))}</>;
}

export function PathSortedBoxes() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{sortBy([{ row: todo }], 'row.text').length}</>;
}

export function PathOrderedRows() {
  const todos = startQuery().todos({ limit: 2 });
  return <>{orderBy(todos.map((todo) => ({ row: todo })), ['row.author.name']).length}</>;
}

export function PathMappedRows() {
  const todos = startQuery().todos({ limit: 2 });
  return <>{map(todos.map((todo) => ({ row: todo })), 'row.text').join()}</>;
}

export function PathGroupedRows() {
  const todos = startQuery().todos({ limit: 2 });
  return <>{Object.keys(groupByEs(todos.map((todo) => ({ row: todo })), 'row.done')).join()}</>;
}

export function PathUniqueRows() {
  const todos = startQuery().todos({ limit: 2 });
  return <>{uniqBy(todos.map((todo) => ({ row: todo })), 'row.tags').length}</>;
}

export function PathFoundRow() {
  const todos = startQuery().todos({ limit: 2 });
  return <>{find(todos.map((todo) => ({ row: todo })), ['row.text', 'x']) ? 1 : 0}</>;
}

export function PathFilteredRows() {
  const todos = startQuery().todos({ limit: 2 });
  return <>{filter(todos.map((todo) => ({ row: todo })), { row: { done: true } }).length}</>;
}

export function PathKeyedRows() {
  const todos = startQuery().todos({ limit: 2 });
  return <>{keyBy(todos.map((todo) => ({ row: todo })), 'row.author.name').x ? 1 : 0}</>;
}

export function PathConstRows() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.map((todo) => ({ label: 'x', row: todo }));
  return <>{sortBy(rows, 'row.text').length}</>;
}

export function PathSearchedRows() {
  const todos = startQuery().todos({ limit: 2 });
  const keyed = new Keyed(todos.map((todo) => ({ row: todo })), { keys: ['row.author.name'] });
  return <>{keyed.search('x').length}</>;
}

export function PathSearchedNameList() {
  const todos = startQuery().todos({ limit: 2 });
  const keyed = new Keyed(todos.map((todo) => ({ row: todo })), { keys: [{ name: ['row', 'author', 'name'], weight: 1 }] });
  return <>{keyed.search('x').length}</>;
}

export function PathSearchedKeyList() {
  const todos = startQuery().todos({ limit: 2 });
  const keyed = new Keyed(todos.map((todo) => ({ row: todo })), { keys: [['row', 'text']] });
  return <>{keyed.search('x').length}</>;
}

export function PathTableRows() {
  const todos = startQuery().todos({ limit: 2 });
  const table = useReactTable({ data: todos.map((todo) => ({ row: todo })), columns: [{ accessorKey: 'row.text' }], getCoreRowModel: getCoreRowModel() });
  return <>{table.getRowModel().rows.length}</>;
}

export function PathChartRows() {
  const todos = startQuery().todos({ limit: 2 });
  return <BarChart data={todos.map((todo) => ({ row: todo }))}><Bar dataKey="row.author.name" /></BarChart>;
}

export function PathChartConstRows() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.map((todo) => ({ label: todo.id, row: todo }));
  return <BarChart data={rows}><Bar dataKey="row.done" /></BarChart>;
}

export function PathBracketsInBox() {
  const todos = startQuery().todos({ limit: 2 });
  return <>{String(get({ list: todos }, 'list[0].author.name'))}</>;
}

export function PathTwoDeepRows() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.map((todo) => ({ inner: { row: todo } }));
  return <>{maxBy(rows, 'inner.row.text')?.inner.row.id}</>;
}

export function PathKeyedValues() {
  const todos = startQuery().todos({ limit: 2 });
  return <>{map(keyBy(todos, 'id'), 'author.name').join()}</>;
}

// A path that ends where the data is, in an object written in the call: the library gives back what holds it, and what
// is read of that is followed where it is read.
export function PathEndsAtData() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{get({ row: todo }, 'row').author?.name}</>;
}

export function PathPickedToData() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{pick({ row: todo }, 'row').row.text}</>;
}

// A path into a member the code added to a copy of the data: the fields it names are read where the member comes from.
// Each was left out of the query, with nothing said.
export function PathToAdded() {
  const { viewer } = startQuery();
  const row = { ...startQuery().todo({ id: '1' })!, owner: viewer! };
  return <>{String(get(row, 'owner.name'))}</>;
}

export function PathToAddedList() {
  const { viewer } = startQuery();
  const row = { ...startQuery().todo({ id: '1' })!, owner: viewer! };
  return <>{String(getEs(row, ['owner', 'name']))}</>;
}

export function PathToAddedSorted() {
  const { viewer } = startQuery();
  const rows = startQuery().todos({ limit: 2 }).map((todo) => ({ ...todo, owner: viewer! }));
  return <>{sortBy(rows, 'owner.name').map((row) => row.id)}</>;
}

export function PathToAddedFound() {
  const { viewer } = startQuery();
  const rows = startQuery().todos({ limit: 2 }).map((todo) => ({ ...todo, owner: viewer! }));
  return <>{find(rows, ['owner.name', 'user 1'])?.id}</>;
}
