import { createElement } from 'react';
import { startQuery, type Todo } from '../graphql';

// Schema data spread into a component whose props do not declare it: inside, it is not schema data to the type checker,
// so what the component reads of it (through a cast, any, or a serializer) is not fetched. Each is TACTIQL1160 at the
// spread; each was silent.
function SpreadPropCastBadge({ label, ...rest }: { label: string }) {
  const todo = (rest as { todo: { author: { name: string } } }).todo;
  return <span>{label}: {todo.author.name}</span>;
}
function SpreadPropAnyBadge(props: { label: string }) {
  const todo = (props as any).todo;
  return <span>{props.label}: {todo.author.name}</span>;
}
function SpreadPropTitleBadge({ label, ...rest }: { label: string }) {
  return <span title={JSON.stringify(rest)}>{label}</span>;
}
export function SpreadPropLiteral() {
  return <div>{startQuery().todos({ limit: 2 }).map((todo) => <SpreadPropCastBadge key={todo.id} label="by" {...{ todo }} />)}</div>;
}
export function SpreadPropAny() {
  return <div>{startQuery().todos({ limit: 2 }).map((todo) => <SpreadPropAnyBadge key={todo.id} label="by" {...{ todo }} />)}</div>;
}
export function SpreadPropHelper() {
  const extra = (todo: Todo) => ({ label: 'by', todo });
  return <div>{startQuery().todos({ limit: 2 }).map((todo) => <SpreadPropTitleBadge key={todo.id} {...extra(todo)} />)}</div>;
}
export function SpreadPropElement() {
  return <div>{startQuery().todos({ limit: 2 }).map((todo) => createElement(SpreadPropAnyBadge, { key: todo.id, label: 'by', ...{ todo } }))}</div>;
}

// Fine: the props handed on, the data's own fields spread, and a prop the component declares.
function SpreadPropInner(props: { label: string }) {
  return <span>{props.label}</span>;
}
function SpreadPropOuter(props: { label: string; todo: Todo }) {
  return <div>{props.todo.text}<SpreadPropInner {...props} /></div>;
}
function SpreadPropText(props: { text: string }) {
  return <span>{props.text}</span>;
}
function SpreadPropDeclared(props: { label: string; todo: Todo }) {
  return <span>{props.label}: {props.todo.author?.name}</span>;
}
export function SpreadPropPassed() {
  return <div>{startQuery().todos({ limit: 2 }).map((todo) => <SpreadPropOuter key={todo.id} label="x" todo={todo} />)}</div>;
}
export function SpreadPropFields() {
  return <div>{startQuery().todos({ limit: 2 }).map((todo) => <SpreadPropText key={todo.id} {...todo} />)}</div>;
}
export function SpreadPropHeld() {
  return <div>{startQuery().todos({ limit: 2 }).map((todo) => { const extra = { label: 'by', todo }; return <SpreadPropDeclared key={todo.id} {...extra} />; })}</div>;
}
