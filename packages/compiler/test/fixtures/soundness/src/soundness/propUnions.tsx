import { startQuery, type Todo, type User } from '../graphql';
import { PuOther } from './propUnionsOther';

// Props typed by a union of objects, each member of which holds the same schema field (Saleor's dashboard types its props
// so): the prop gets the fragment it gets when the props are one object, and what each member's code reads of it is
// selected there. Each component reads in only some of the members, so a read the fragment lacked would throw.
type PuPlainProps = { todo: Todo; isEditable: true } | { todo: Todo; isEditable?: false };
function PuPlainRow(props: PuPlainProps) {
  return <p>{props.todo.text}</p>;
}
export function PuPlain() {
  return <>{startQuery().todos({ limit: 2 }).map((todo) => <PuPlainRow todo={todo} isEditable />)}</>;
}

// Narrowed by its kind before the read: each member's read is selected.
type PuKindProps = { todo: Todo; kind: 'a'; a: string } | { todo: Todo; kind: 'b'; b: number };
function PuKindRow(props: PuKindProps) {
  return <p>{props.kind === 'a' ? props.a + props.todo.text : props.b + (props.todo.author?.name ?? '')}</p>;
}
export function PuKind() {
  return <>{startQuery().todos({ limit: 2 }).map((todo) => <PuKindRow todo={todo} kind="b" b={1} />)}</>;
}

// Renamed in one member: each name its own fragment.
type PuRenamedProps = { todo: Todo; kind: 'a' } | { item: Todo; kind: 'b' };
function PuRenamedRow(props: PuRenamedProps) {
  return <p>{props.kind === 'b' ? props.item.text : String(props.todo.done)}</p>;
}
export function PuRenamed() {
  return <>{startQuery().todos({ limit: 2 }).map((todo) => [<PuRenamedRow todo={todo} kind="a" />, <PuRenamedRow item={todo} kind="b" />])}</>;
}

// Another schema type in another member, which one GraphQL union covers: the fragment is on the union.
type PuOtherTypeProps = { item: Todo; kind: 'todo' } | { item: User; kind: 'user' };
function PuOtherTypeRow(props: PuOtherTypeProps) {
  return <p>{props.kind === 'todo' ? props.item.text : props.item.name}</p>;
}
export function PuOtherType() {
  return <>{startQuery().todos({ limit: 1 }).map((todo) => [<PuOtherTypeRow item={todo} kind="todo" />, todo.author && <PuOtherTypeRow item={todo.author} kind="user" />])}</>;
}

// Left out of a member, undefined or null in others: read where it is there.
type PuAbsentProps = { todo: Todo; kind: 'a' } | { kind: 'b' } | { todo?: undefined; kind: 'c' } | { todo: null; kind: 'd' };
function PuAbsentRow(props: PuAbsentProps) {
  return <p>{props.kind === 'a' ? props.todo.text : 'none'}{'todo' in props && props.todo ? String(props.todo.done) : ''}</p>;
}
export function PuAbsent() {
  return <>{startQuery().todos({ limit: 2 }).map((todo) => <PuAbsentRow todo={todo} kind="a" />)}</>;
}

// An object and a union intersected, through Omit, destructured, a rest, a spread onto another component.
type PuMixedProps = { todo: Todo } & ({ kind: 'a'; a: string } | { kind: 'b'; b: number });
function PuMixedRow(props: Omit<PuMixedProps, 'a'>) {
  return <p>{props.todo.text}</p>;
}
function PuDestructuredRow({ todo, kind }: PuKindProps) {
  return <p>{kind}{todo.done ? 'done' : 'open'}</p>;
}
function PuRestRow({ kind, ...rest }: PuKindProps) {
  return <p>{kind}{rest.todo.author?.name}</p>;
}
function PuSpreadInner(props: PuKindProps) {
  return <b>{props.todo.text}</b>;
}
function PuSpreadRow(props: PuKindProps) {
  return <p>{String(props.todo.done)}<PuSpreadInner {...props} /></p>;
}
export function PuMixed() {
  return <>{startQuery().todos({ limit: 2 }).map((todo) => [
    <PuMixedRow todo={todo} kind="b" />,
    <PuDestructuredRow todo={todo} kind="b" b={2} />,
    <PuRestRow todo={todo} kind="a" a="x" />,
    <PuSpreadRow todo={todo} kind="a" a="y" />,
  ])}</>;
}

// A list, nullable in one member; a plain function's parameter; a component of another module.
type PuListProps = { todos: readonly Todo[]; kind: 'a' } | { todos: readonly Todo[] | null; kind: 'b'; n: number };
function PuListRows(props: PuListProps) {
  return <ul>{(props.todos ?? []).map((todo) => <li>{todo.text}</li>)}</ul>;
}
function puDescribe(given: PuKindProps) {
  return given.kind === 'a' ? given.a + given.todo.text : String(given.todo.done);
}
export function PuElsewhere() {
  const todos = startQuery().todos({ limit: 2 });
  return <>
    <PuListRows todos={todos} kind="b" n={1} />
    {todos.map((todo) => [puDescribe({ todo, kind: 'a', a: '-' }), <PuOther todo={todo} kind="author" />])}
  </>;
}
