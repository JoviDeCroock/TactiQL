import { forwardRef, memo, useMemo } from 'react';
import { get } from 'lodash';
import { startQuery, type Todo, type User } from '../graphql';

// A prop typed with some of a schema type's fields, an object field among them: the type states its other fields (`text`,
// fetched where the data is passed), and what the component reads of the object field is followed, as for a parameter typed
// so itself. Was: TACTIQL1001 at `todo.author` and TACTIQL1007 at the element, `author` selected empty.
type Picked = Pick<Todo, 'text' | 'author'>;

function Row({ todo }: { todo: Picked }) {
  return <li>{todo.text} {todo.author?.name}</li>;
}
export function Prop() {
  const todos = startQuery().todos({ limit: 1 });
  return <ul>{todos.map((todo) => <Row key={todo.id} todo={todo} />)}</ul>;
}
// A parameter, and a hook's: followed already, as they are.
function label(todo: Picked) {
  return todo.text + (todo.author?.name ?? '');
}
export function Param() {
  const todo = startQuery().todos({ limit: 2 })[0]!;
  return <p>{label(todo)}</p>;
}
function useBlurb(todo: Picked) {
  return useMemo(() => todo.text + (todo.author?.name ?? ''), [todo]);
}
export function Hook() {
  const todo = startQuery().todos({ limit: 3 })[0]!;
  return <p>{useBlurb(todo)}</p>;
}
const MemoRow = memo(({ todo }: { todo: Picked }) => <li>{todo.text} {todo.author?.name}</li>);
export function Memoized() {
  const todo = startQuery().todos({ limit: 4 })[0]!;
  return <MemoRow todo={todo} />;
}
const RefRow = forwardRef<HTMLLIElement, { todo: Picked }>(({ todo }) => <li>{todo.text} {todo.author?.name}</li>);
export function Forwarded() {
  const todo = startQuery().todos({ limit: 5 })[0]!;
  return <RefRow todo={todo} />;
}
// Omit, Partial, Readonly, an interface that extends one: the same.
function OmitRow({ todo }: { todo: Omit<Todo, 'id' | 'done' | 'note' | 'comments' | 'tags'> }) {
  return <li>{todo.text} {todo.author?.name}</li>;
}
export function Omitted() {
  const todo = startQuery().todos({ limit: 6 })[0]!;
  return <OmitRow todo={todo} />;
}
function PartialRow({ todo }: { todo: Partial<Picked> }) {
  return <li>{todo.text} {todo.author?.name}</li>;
}
export function Partly() {
  const todo = startQuery().todos({ limit: 7 })[0]!;
  return <PartialRow todo={todo} />;
}
function ReadonlyRow({ todo }: { todo: Readonly<Picked> }) {
  return <li>{todo.text} {todo.author?.name}</li>;
}
export function Frozen() {
  const todo = startQuery().todos({ limit: 8 })[0]!;
  return <ReadonlyRow todo={todo} />;
}
interface RowData extends Picked {
  extra?: number;
}
function ExtendedRow({ todo }: { todo: RowData }) {
  return <li>{todo.text} {todo.author?.name}</li>;
}
export function Extended() {
  const todo = startQuery().todos({ limit: 9 })[0]!;
  return <ExtendedRow todo={todo} />;
}
// The object field a list, and read two deep.
function TodosRow({ user }: { user: Pick<User, 'name' | 'todos'> }) {
  return <li>{user.name} {user.todos.map((todo) => todo.text).join(', ')}</li>;
}
export function Listed() {
  const user = startQuery().todos({ limit: 10 })[0]!.author!;
  return <TodosRow user={user} />;
}
function DeepRow({ todo }: { todo: Picked }) {
  return <li>{todo.author?.todos[0]?.author?.name}</li>;
}
export function Deep() {
  const todo = startQuery().todos({ limit: 11 })[0]!;
  return <DeepRow todo={todo} />;
}
// Handed on inside: to a child component, whose fragment it spreads, and to a package, read by what the call names.
function Name({ user }: { user: User }) {
  return <b>{user.name}</b>;
}
function ChildRow({ todo }: { todo: Picked }) {
  return <li>{todo.text}{todo.author && <Name user={todo.author} />}</li>;
}
export function Child() {
  const todo = startQuery().todos({ limit: 12 })[0]!;
  return <ChildRow todo={todo} />;
}
function PackageRow({ todo }: { todo: Picked }) {
  return <li>{todo.text}{get(todo.author, 'name')}</li>;
}
export function Packaged() {
  const todo = startQuery().todos({ limit: 13 })[0]!;
  return <PackageRow todo={todo} />;
}
// The rest of the data passed as such a prop.
function ShowRest({ todo }: { todo: Omit<Todo, 'id' | 'note' | 'comments' | 'tags'> }) {
  return <li>{todo.text} {todo.author?.name}</li>;
}
export function RestPassed() {
  const { id: _id, ...rest } = startQuery().todos({ limit: 14 })[0]!;
  return <ShowRest todo={rest} />;
}
// Within a parameter's object, not a component's props.
function boxed(box: { todo: Picked }) {
  return box.todo.author?.name;
}
export function Boxed() {
  const todo = startQuery().todos({ limit: 15 })[0]!;
  return <p>{boxed({ todo })}</p>;
}
