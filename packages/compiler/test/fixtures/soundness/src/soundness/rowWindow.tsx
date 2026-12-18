import { List, PlainRow, type RowComponentProps } from 'window-rows';
import { startQuery, type Todo } from '../graphql';
import { RemoteRow } from './rowWindowParts';

// A row component of the module given to a list beside `rowProps` (react-window 2): the list calls it with what
// `rowProps` holds, through its own type parameter, so what it reads of a member is selected on that member's data.
// Was: TACTIQL1352 at the list, and nothing selected.
function TextRow({ index, todos }: RowComponentProps<{ todos: readonly Todo[] }>) {
  return <i>{todos[index]?.text}</i>;
}
export function Declared() {
  const todos = startQuery().todos();
  return <List rowComponent={TextRow} rowCount={todos.length} rowHeight={20} rowProps={{ todos }} />;
}
const DoneRow = ({ index, todos }: RowComponentProps<{ todos: readonly Todo[] }>) => <i>{todos[index]?.done ? 'x' : ''}</i>;
export function Arrow() {
  const todos = startQuery().todos();
  return <List rowComponent={DoneRow} rowCount={todos.length} rowHeight={20} rowProps={{ todos }} />;
}
export function Inline() {
  const todos = startQuery().todos();
  return <List rowComponent={({ index, todos }) => <i>{todos[index]?.author?.name}</i>} rowCount={todos.length} rowHeight={20} rowProps={{ todos }} />;
}
export function FromConst() {
  const todos = startQuery().todos();
  const rowProps = { todos };
  return <List rowComponent={TextRow} rowCount={todos.length} rowHeight={20} rowProps={rowProps} />;
}
function ItemRow({ index, items }: RowComponentProps<{ items: readonly Todo[] }>) {
  return <i>{items[index]?.text}</i>;
}
export function Renamed() {
  const todos = startQuery().todos();
  return <List rowComponent={ItemRow} rowCount={todos.length} rowHeight={20} rowProps={{ items: todos }} />;
}
// Two lists of the same type: each is given what the row reads of either (fetched and not read at worst).
function PairRow({ index, open, closed }: RowComponentProps<{ open: readonly Todo[]; closed: readonly Todo[] }>) {
  return <i>{open[index]?.text}{closed[index]?.done ? 'x' : ''}</i>;
}
export function TwoLists() {
  const open = startQuery().todos({ limit: 1 });
  const closed = startQuery().todos({ limit: 2 });
  return <List rowComponent={PairRow} rowCount={open.length} rowHeight={20} rowProps={{ open, closed }} />;
}
// A list beside plain values.
function LabelRow({ index, todos, label, size }: RowComponentProps<{ todos: readonly Todo[]; label: string; size: number }>) {
  return <i>{label}{size}{todos[index]?.note()}</i>;
}
export function Mixed() {
  const todos = startQuery().todos();
  return <List rowComponent={LabelRow} rowCount={todos.length} rowHeight={20} rowProps={{ todos, label: 'Todos', size: 3 }} />;
}
// The list's height function is given `rowProps` too.
export function Height() {
  const todos = startQuery().todos();
  return <List rowComponent={TextRow} rowCount={todos.length} rowHeight={(index, { todos }) => todos[index]?.tags.length ?? 20} rowProps={{ todos }} />;
}
// A row component of another module, which reads by its own fragment.
export function Remote() {
  const todos = startQuery().todos();
  return <List rowComponent={RemoteRow} rowCount={todos.length} rowHeight={20} rowProps={{ todos }} />;
}
// A row component that reads nothing of the rows: nothing to fetch, and nothing reads them out of sight.
function IndexRow({ index }: RowComponentProps<{ todos: readonly Todo[] }>) {
  return <i>{index}</i>;
}
export function Blank() {
  const todos = startQuery().todos();
  return <List rowComponent={IndexRow} rowCount={todos.length} rowHeight={20} rowProps={{ todos }} />;
}
// Said: the package's own row component, whose code is out of sight.
export function Packaged() {
  const todos = startQuery().todos();
  return <List rowComponent={PlainRow} rowCount={todos.length} rowHeight={20} rowProps={{ items: todos }} />;
}
