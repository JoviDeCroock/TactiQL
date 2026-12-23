import { cloneElement, createContext, type ReactNode, useContext } from 'react';
import { DataGrid, type GridColDef } from 'mui-like';
import { startQuery, type Todo } from '../graphql';

// A copy of schema data handed to a component as a prop keeps the reads of what it copies: what the component (and the
// components it hands the copy on to) reads of it is selected on the data copied, as for a copy handed to a function.

function Show({ todo }: { todo: Todo & { extra: number } }) {
  return <p>{todo.author?.name} {todo.extra}</p>;
}
function ShowText({ todo }: { todo: Todo }) {
  return <p>{todo.text}</p>;
}
export function Override() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Show todo={{ ...todo, extra: 1 }} />;
}
export function Plain() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <ShowText todo={{ ...todo }} />;
}
export function InConst() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const copy = { ...todo, extra: 1 };
  return <Show todo={copy} />;
}

// The copy made by a helper of the project.
function withFlag(todo: Todo) {
  return { ...todo, flag: true };
}
function Flagged({ todo }: { todo: Todo & { flag: boolean } }) {
  return <p>{todo.done ? 'done' : ''} {todo.flag ? '!' : ''}</p>;
}
export function FromHelper() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Flagged todo={withFlag(todo)} />;
}

// A list of copies, each row read by the component and by the component it hands the row to.
type Row = Todo & { selected: boolean };
function RowAuthor({ row }: { row: Row }) {
  return <i>{row.author?.name}</i>;
}
function Table({ rows }: { rows: readonly Row[] }) {
  return <ul>{rows.map((row) => <li key={row.id}>{row.text} {row.selected ? 'x' : ''} <RowAuthor row={row} /></li>)}</ul>;
}
export function ListOfCopies() {
  const todos = startQuery().todos({ limit: 2 });
  const ids = new Set(['1']);
  return <Table rows={todos.map((t) => ({ ...t, selected: ids.has(t.id) }))} />;
}
function Plainlist({ rows }: { rows: readonly Todo[] }) {
  return <ul>{rows.map((row) => <li key={row.id}>{row.done ? 'x' : ''}</li>)}</ul>;
}
export function ListSpread() {
  const todos = startQuery().todos({ limit: 2 });
  return <Plainlist rows={[...todos]} />;
}
export function FilteredCopies() {
  const todos = startQuery().todos({ limit: 2 });
  return <Table rows={todos.filter((t) => !t.done).map((t) => ({ ...t, selected: false }))} />;
}

// The copy nested in what is handed over.
function Holder({ item }: { item: { todo: Todo } }) {
  return <p>{item.todo.text}</p>;
}
export function Nested() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Holder item={{ todo: { ...todo } }} />;
}
export function NestedSpreadAttribute() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <ShowText {...{ todo: { ...todo } }} />;
}
function Slot({ children }: { children: Todo }) {
  return <p>{children.tags.join(', ')}</p>;
}
export function AsChildren() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Slot>{{ ...todo }}</Slot>;
}
const TodoContext = createContext<Todo | null>(null);
function ContextText() {
  return <p>{useContext(TodoContext)?.text}</p>;
}
export function ThroughContext() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <TodoContext.Provider value={{ ...todo }}><ContextText /></TodoContext.Provider>;
}
export function Cloned() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return cloneElement(<ShowText todo={todo} />, { todo: { ...todo, text: todo.text } });
}
function Render({ value, render }: { value: Todo; render: (todo: Todo) => ReactNode }) {
  return <div>{render(value)}</div>;
}
export function RenderProp() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Render value={{ ...todo }} render={(t) => <b>{t.done ? 'x' : ''}</b>} />;
}

// A schema field written over: the component's read of it is a read of the value written, not of the data.
function ShowBoth({ todo }: { todo: Todo }) {
  return <p>{todo.text} {todo.done ? 'x' : ''}</p>;
}
export function Overridden() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const draft = 'draft';
  return <ShowBoth todo={{ ...todo, text: draft }} />;
}

// What is left of the data after taking a field out.
function ShowRest({ todo }: { todo: Omit<Todo, 'id'> }) {
  return <p>{todo.text}</p>;
}
export function Rest() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { id, ...rest } = todo;
  return <p>{id}<ShowRest todo={rest} /></p>;
}

// Copies handed to a package's component: as the rows themselves would be.
const columns: GridColDef<Row>[] = [{ field: 'text' }, { field: 'done', renderCell: ({ row }) => row.author?.name }];
export function PackageCopies() {
  const todos = startQuery().todos({ limit: 2 });
  return <DataGrid rows={todos.map((t) => ({ ...t, selected: false }))} columns={columns} />;
}
export function PackageRows() {
  const todos = startQuery().todos({ limit: 2 });
  return <DataGrid rows={todos as readonly Row[]} columns={columns} />;
}

// A copy that also holds other schema data under a field of the data: followed where both come from one selection (what
// is read of the field is selected there). Two data spread: the fragment is spread on both.
function ShowAuthor({ todo }: { todo: Todo }) {
  return <p>{todo.author?.name} {todo.text}</p>;
}
export function OtherAuthor() {
  const [todo, other] = startQuery().todos({ limit: 2 });
  return <ShowAuthor todo={{ ...todo!, author: other!.author }} />;
}
export function TwoSpreads() {
  const [todo, other] = startQuery().todos({ limit: 2 });
  return <ShowAuthor todo={{ ...todo!, ...other! }} />;
}

// The same copies handed to functions: one rule for both.
function authorName(t: Todo & { extra?: number }) {
  return t.author?.name;
}
function texts(rows: readonly Row[]) {
  return rows.map((row) => row.text + row.author?.name);
}
export function CallInConst() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const copy = { ...todo, extra: 1 };
  return authorName(copy);
}
export function CallFromHelper() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return authorName(withFlag(todo));
}
export function CallListOfCopies() {
  const todos = startQuery().todos({ limit: 2 });
  return texts(todos.map((t) => ({ ...t, selected: false })));
}

// The data spread into an element's props, where the component takes its props as the data: the props are a copy of it.
function ShowProps(props: Todo & { extra?: number }) {
  return <p>{props.text}{props.author?.name}</p>;
}
export function SpreadProps() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <ShowProps {...todo} />;
}
export function SpreadPropsExtra() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <ShowProps {...todo} extra={1} />;
}
export function SpreadPropsCopy() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <ShowProps {...{ ...todo, extra: 1 }} />;
}
export function SpreadPropsOther() {
  const [todo, other] = startQuery().todos({ limit: 2 });
  return <ShowProps {...todo!} author={other!.author} />;
}

// The rest of the data after taking a field out, handed on as the data.
function ShowWhole({ todo }: { todo: Todo & { extra?: number } }) {
  return <p>{todo.text}{todo.author?.name}</p>;
}
export function RestWhole() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { id: _id, ...rest } = todo;
  // @ts-expect-error the rest has no id, which the type asks for (the code reads none)
  return <ShowWhole todo={rest} />;
}
export function RestCalled() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { done: _done, ...rest } = todo;
  return authorName({ ...rest, done: false });
}

// The same from another selection: what "ShowAuthor" reads of the author is not the data copied's, TACTIQL1007.
export function OtherListAuthor() {
  const todo = startQuery().todos({ limit: 2 })[0]!;
  const other = startQuery().todos({ limit: 3 })[1]!;
  return <ShowAuthor todo={{ ...todo, author: other.author }} />;
}
