// @ts-expect-error: no such export, on purpose: a parameter typed by it is typed any
import type { ComponentPropz } from 'react';
import { createElement, memo } from 'react';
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

function readName(get: () => any) {
  return get().author?.name;
}

export function Result() {
  const todo = startQuery().todo({ id: '12' })!;
  return readName(() => todo);
}

function ViaProp({ source }: { source: any }) {
  return <i>{source.get().done}</i>;
}

export function ResultProp() {
  const todo = startQuery().todo({ id: '13' })!;
  const source = { get: () => todo };
  return <ViaProp {...{ source }} />;
}

export function ViaMethod() {
  const todo = startQuery().todo({ id: '14' })!;
  return <ViaProp source={{ get() { return todo; } }} />;
}

export function ScalarResult() {
  const todo = startQuery().todo({ id: '15' })!;
  return <ViaProp source={{ get: () => ({ done: todo.done }) }} />;
}

const Cached = memo(ViaProp);
export function Indirect() {
  const todo = startQuery().todo({ id: '16' })!;
  const a = readName.call(null, () => todo);
  const b = createElement(ViaProp, { source: { get: () => todo } });
  return <>{a}{b}<Cached source={{ get: () => todo }} /></>;
}

function Unchecked({ item }: { item: any }) {
  return <b>{item.text}</b>;
}

export function UnknownSpread() {
  const todo = startQuery().todo({ id: '17' })!;
  const item: unknown = todo;
  return <Unchecked {...{ item }} />;
}

function readGeneric<T extends { item: any }>(get: () => T) {
  return get().item.author?.name;
}

function readMethod<T extends { get(): any }>(source: T) {
  return source.get().author?.name;
}

export function Constrained() {
  const todo = startQuery().todo({ id: '18' })!;
  const source = { get: () => todo };
  return [readGeneric(() => ({ item: todo })), readMethod(source)];
}

export function Replaced() {
  const todo = startQuery().todo({ id: '19' })!;
  const previous = { source: { get: () => todo } };
  const source = { get: () => ({ done: todo.done }) };
  return <><ViaProp {...previous} source={source} />{ViaProp({ ...previous, source })}</>;
}

// Each return type is a new instantiation of the same callable.
type Step<T> = () => Step<T[]>;
function advance(step: Step<unknown>) { return step(); }
export function Steps(step: Step<string>) { return advance(step); }

function readRest(label: string, ...args: (() => any)[]) {
  return label + args[0]!().author?.name;
}

function readPair(...args: [() => Todo, () => any]) {
  return args[0]() === args[1]().author?.name;
}

export function Rest() {
  const todo = startQuery().todo({ id: '20' })!;
  const pair = () => [() => todo, () => todo] as const;
  const many = () => [() => todo];
  return [
    readRest('a', () => todo),
    readRest.apply(null, ['b', () => todo]),
    readRest('c', ...many()),
    readPair(...pair()),
    readName(...[() => todo] as const),
  ];
}

export function ScalarRest() {
  const todo = startQuery().todo({ id: '21' })!;
  const pair = () => [() => todo, () => ({ author: { name: todo.text } })] as const;
  function* labels() {
    yield () => ({ author: { name: todo.text } });
    return () => todo; // The iterator's final value is never passed.
  }
  return [readPair(...pair()), readRest('d', ...labels())];
}

function readLoose(...args: any[]) {
  return args[1].author?.name;
}

export function Iterables() {
  const todo = startQuery().todo({ id: '22' })!;
  const readers = new Set([() => todo]);
  return [readRest('e', ...readers), readLoose('f', todo)];
}

type GetRow = () => any;
type Box = { get(): any };

export function TypedCallback() {
  const todo = startQuery().todo({ id: '23' })!;
  const get: GetRow = () => todo;
  return get().author?.name;
}

export function TypedMethod() {
  const todo = startQuery().todo({ id: '24' })!;
  const box: Box = { get() { return todo; } };
  return box.get().author?.name;
}

export function TypedHolder() {
  const todo = startQuery().todo({ id: '25' })!;
  const from = { get: () => todo };
  const box: Box = from;
  return box.get().author?.name;
}

export function Assigned() {
  const todo = startQuery().todo({ id: '26' })!;
  let get: GetRow;
  get = () => todo;
  return get().author?.name;
}

export function TypedFactory() {
  const todo = startQuery().todo({ id: '27' })!;
  function make(): GetRow { return () => todo; }
  return make()().author?.name;
}

export function TypedScalar() {
  const todo = startQuery().todo({ id: '28' })!;
  const get: GetRow = () => ({ text: todo.text });
  return get().text;
}

export function Stored() {
  const todo = startQuery().todo({ id: '29' })!;
  const row: { item: any } = { item: todo };
  const list: any[] = [todo];
  const get = (() => todo) as any;
  return [row.item.author?.name, list[0].done, get().text];
}

export function TypedPair() {
  const todo = startQuery().todo({ id: '30' })!;
  const pair: [Todo, any] = [todo, todo.done];
  return pair[0].text + pair[1];
}
