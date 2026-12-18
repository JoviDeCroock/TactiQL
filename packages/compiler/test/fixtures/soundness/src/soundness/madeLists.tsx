import { List } from 'window-rows';
import { Select } from 'option-select';
import { startQuery, type Todo } from '../graphql';

declare function keep(value: unknown): void;

// A const of this module holding an object the code wrote, only placed in a list and mapped: each member is what is
// written there. Was: TACTIQL1001 at each read, and nothing selected.
export function ConstObject() {
  const todos = startQuery().todos();
  const own = { todos };
  return <i>{[own].map(({ todos }) => todos[0]?.text)}</i>;
}
export function ConstRenamed() {
  const todos = startQuery().todos();
  const own = { todos };
  return <i>{[own].map(({ todos: rows }) => rows[0]?.done ? 'x' : '')}</i>;
}
export function ConstMember() {
  const todos = startQuery().todos();
  const own = { todos };
  return <i>{[own].map((each) => each.todos.map((todo) => todo.author?.name))}</i>;
}
export function ConstLooped() {
  const todos = startQuery().todos();
  const own = { title: 'All', items: todos };
  const out: string[] = [];
  for (const { items } of [own]) for (const todo of items) out.push(todo.text);
  return <i>{out}</i>;
}
// Two consts with different lists at one name: each gets what is read.
export function TwoConsts() {
  const open = startQuery().todos({ limit: 1 });
  const closed = startQuery().todos({ limit: 2 });
  const first = { title: 'Open', items: open };
  const second = { title: 'Closed', items: closed };
  return <i>{[first, second].map(({ title, items }) => <b key={title}>{items.map((todo) => todo.text)}</b>)}</i>;
}
// In place beside a const.
export function Mixed() {
  const open = startQuery().todos({ limit: 1 });
  const closed = startQuery().todos({ limit: 2 });
  const second = { title: 'Closed', items: closed };
  return <i>{[{ title: 'Open', items: open }, second].map(({ items }) => items.map((todo) => todo.done))}</i>;
}
// A package's callback given an object the code made beside it. Was: TACTIQL1001.
export function RowDestructured() {
  const todos = startQuery().todos();
  return <List rowComponent={({ index, todos }) => <i>{todos[index]?.done ? 'x' : ''}</i>} rowCount={1} rowHeight={20} rowProps={{ todos }} />;
}
export function RowMapped() {
  const todos = startQuery().todos();
  return <List rowComponent={({ todos }) => <i>{todos.map((todo) => todo.text)}</i>} rowCount={1} rowHeight={20} rowProps={{ todos }} />;
}
export function RowProps() {
  const todos = startQuery().todos();
  return <List rowComponent={(props) => <i>{props.todos.map((todo) => todo.author?.name)}</i>} rowCount={1} rowHeight={20} rowProps={{ todos }} />;
}
export function RowConst() {
  const todos = startQuery().todos();
  const rowProps = { todos };
  return <List rowComponent={({ todos }) => <i>{todos.map((todo) => todo.text)}</i>} rowCount={1} rowHeight={20} rowProps={rowProps} />;
}
// Said: a const that something writes or hands on after it is made (a member assigned, Object.assign, handed to a
// function, assigned through an alias, a prop's object assigned) is not counted as written in place: its members' reads stay
// TACTIQL1001 (and the write is said where the compiler says writes, TACTIQL1007).
export function Assigned() {
  const open = startQuery().todos({ limit: 1 });
  const closed = startQuery().todos({ limit: 2 });
  const own = { title: 'Open', items: open };
  own.items = closed;
  return <i>{[own].map(({ items }) => items.map((todo) => todo.text))}</i>;
}
export function Assign() {
  const open = startQuery().todos({ limit: 1 });
  const closed = startQuery().todos({ limit: 2 });
  const own = { title: 'Open', items: open };
  Object.assign(own, { items: closed });
  return <i>{[own].map(({ items }) => items.map((todo) => todo.text))}</i>;
}
export function Handed() {
  const open = startQuery().todos({ limit: 1 });
  const own = { title: 'Open', items: open };
  keep(own);
  return <i>{[own].map(({ items }) => items.map((todo) => todo.text))}</i>;
}
export function Aliased() {
  const open = startQuery().todos({ limit: 1 });
  const closed = startQuery().todos({ limit: 2 });
  const own = { title: 'Open', items: open };
  const alias = own;
  alias.items = closed;
  return <i>{[own].map(({ items }) => items.map((todo) => todo.text))}</i>;
}
export function RowAssigned() {
  const open = startQuery().todos({ limit: 1 });
  const closed = startQuery().todos({ limit: 2 });
  const rowProps = { todos: open };
  rowProps.todos = closed;
  return <List rowComponent={({ todos }) => <i>{todos.map((todo) => todo.text)}</i>} rowCount={1} rowHeight={20} rowProps={rowProps} />;
}
// Said: a list or object from elsewhere, a member that may come from a spread, one under a computed key, a `let` reassigned.
export function FromParameter({ sections }: { sections: readonly { title: string; items: readonly Todo[] }[] }) {
  return <i>{sections.map(({ items }) => items.map((todo) => todo.text))}</i>;
}
export function SpreadBase({ base }: { base: { title: string; items: readonly Todo[] } }) {
  const extra = { ...base, title: 'More' };
  return <i>{[extra].map(({ items }) => items.map((todo) => todo.text))}</i>;
}
export function Computed({ name }: { name: string }) {
  const todos = startQuery().todos();
  const own = { [name]: todos } as { items: readonly Todo[] };
  return <i>{[own].map(({ items }) => items.map((todo) => todo.text))}</i>;
}
export function Reassigned() {
  const todos = startQuery().todos();
  let own = { items: todos };
  own = { items: todos.slice(1) };
  return <i>{[own].map(({ items }) => items.map((todo) => todo.text))}</i>;
}
// A package's callback given the groups the code made around the rows.
export function Groups() {
  const todos = startQuery().todos();
  return <Select options={[{ label: 'Todos', options: todos }]} formatGroupLabel={(group) => `${group.label} ${group.options.map((todo) => todo.text).join()}`} />;
}
