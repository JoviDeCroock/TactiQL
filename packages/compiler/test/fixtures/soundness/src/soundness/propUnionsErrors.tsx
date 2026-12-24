import { startQuery, type PageInfo, type Todo } from '../graphql';

// Props typed by a union of objects whose prop is, in some member, of a type the compiler cannot follow the data into: no
// fragment, and the data passed to it and what is read of it are errors (propUnions.tsx follows the ones it can).

// any in a member: the read in the other member would not be followed.
type PueAnyProps = { todo: Todo; kind: 'a' } | { todo: any; kind: 'b' };
function PueAnyRow(props: PueAnyProps) {
  return <p>{props.kind === 'b' ? props.todo.text : String(props.todo.done)}</p>;
}
export function PueAny() {
  return <>{startQuery().todos({ limit: 2 }).map((todo) => <PueAnyRow todo={todo} kind="b" />)}</>;
}

// object, a type of the project's own, a record, unknown: data the compiler does not follow in that member.
type PueObjectProps = { todo: Todo; kind: 'a' } | { todo: object; kind: 'b' };
function PueObjectRow(props: PueObjectProps) {
  return <p>{props.kind === 'b' ? (props.todo as Todo).text : String(props.todo.done)}</p>;
}
type PueOwnProps = { todo: Todo; kind: 'a' } | { todo: { text: string }; kind: 'b' };
function PueOwnRow(props: PueOwnProps) {
  return <p>{props.kind === 'b' ? props.todo.text : String(props.todo.done)}</p>;
}
type PueRecordProps = { todo: Todo; kind: 'a' } | { todo: Record<string, unknown>; kind: 'b' };
function PueRecordRow(props: PueRecordProps) {
  return <p>{props.kind === 'b' ? String(props.todo.text) : String(props.todo.done)}</p>;
}
export function PueTyped() {
  return <>{startQuery().todos({ limit: 2 }).map((todo) => [
    <PueObjectRow todo={todo} kind="b" />,
    <PueOwnRow todo={todo} kind="b" />,
    <PueRecordRow todo={todo} kind="b" />,
  ])}</>;
}

// Two schema types no GraphQL type covers: one fragment cannot hold both.
type PueUncoveredProps = { item: Todo; kind: 'a' } | { item: PageInfo; kind: 'b' };
function PueUncoveredRow(props: PueUncoveredProps) {
  return <p>{props.kind === 'a' ? props.item.text : props.item.endCursor}</p>;
}
export function PueUncovered() {
  return <>{startQuery().todos({ limit: 2 }).map((todo) => <PueUncoveredRow item={todo} kind="a" />)}</>;
}
