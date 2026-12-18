// @ts-expect-error: no such export, on purpose: a parameter typed by it is typed any
import type { ComponentPropz } from 'react';
import { startQuery, type Todo } from '../graphql';

// Schema data handed to a function or component of the project at a place the checker types any: a written `any`, a
// parameter with no type (implicit any), a type that does not resolve (the error type). What the body reads of it
// cannot be followed back to the query, the same as for `show(todo: any)` called with it.

function AnyProps({ todo }: any) {
  return <b>{todo.text}</b>;
}

export function JsxDestructured() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <AnyProps todo={todo} />;
}

function WholeAny(props: any) {
  return <b>{props.todo.done}</b>;
}

export function JsxWhole() {
  const todo = startQuery().todo({ id: '2' });
  return todo && <WholeAny todo={todo} />;
}

function SpreadAny(props: any) {
  return <b>{props.todo.text}</b>;
}

export function JsxSpread() {
  const todo = startQuery().todo({ id: '3' });
  return todo && <SpreadAny {...{ todo }} />;
}

function ChildAny({ children }: any) {
  return <b>{children.text}</b>;
}

export function JsxChild() {
  const todo = startQuery().todo({ id: '4' });
  return todo && <ChildAny>{todo}</ChildAny>;
}

function MemberAny(props: { todo: any }) {
  return <b>{props.todo.text}</b>;
}

export function JsxMember() {
  const todo = startQuery().todo({ id: '5' });
  return todo && <MemberAny todo={todo} />;
}

export function CallMember() {
  const todo = startQuery().todo({ id: '6' });
  return todo && MemberAny({ todo });
}

// @ts-expect-error: Missing is no type
function errored(todo: Missing) {
  return todo.text;
}

export function CallErrorType() {
  const todo = startQuery().todo({ id: '7' });
  return todo && errored(todo);
}

function Errored(props: ComponentPropz<typeof AnyProps>) {
  return <b>{props.todo.text}</b>;
}

export function JsxErrorType() {
  const todo = startQuery().todo({ id: '8' });
  return todo && <Errored todo={todo} />;
}

// @ts-expect-error: no type, so implicit any
function implicit(todo) {
  return todo.text;
}

export function CallImplicit() {
  const todo = startQuery().todo({ id: '9' });
  return todo && implicit(todo);
}

// A component typed with its props, handed the data in a spread: followed, as an attribute is.
function TypedRow({ todo }: { todo: Todo }) {
  return <b>{todo.text}</b>;
}

export function JsxSpreadTyped() {
  const todo = startQuery().todo({ id: '10' });
  return todo && <TypedRow {...{ todo }} />;
}

export function JsxSpreadTypedHeld() {
  const todo = startQuery().todo({ id: '11' });
  if (!todo) return null;
  const props = { todo };
  return <TypedRow {...props} />;
}
