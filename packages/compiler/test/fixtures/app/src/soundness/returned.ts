import { startQuery, type Todo } from '../graphql';

// A function a call returns, called with schema data, and a function whose result is
// read, that may be one of several functions: what every function it may be reads is
// selected, or the call is an error that says what to change, never what one of them reads.
const text = (todo: Todo) => todo.text;
const author = (todo: Todo) => todo.author?.name;
const cells = { text, author };

function pickCond(kind: string) {
  return kind === 'text' ? text : author;
}
const pickKey = (key: keyof typeof cells) => cells[key];
function pickReturns(kind: string) {
  if (kind === 'text') return text;
  return author;
}
function overloaded(kind: 'text'): typeof text;
function overloaded(kind: 'author'): typeof author;
function overloaded(kind: string) {
  return kind === 'text' ? text : author;
}
class Holder {
  constructor(private cell: (todo: Todo) => unknown) {}
  get() {
    return this.cell;
  }
}
const curried = (big: boolean) => (todo: Todo) => (big ? todo.text : todo.done);

const first = () => startQuery().todos({ limit: 1 })[0]!;
const second = () => startQuery().todos({ limit: 2 })[1]!;

export function Conditional(kind: string) {
  return pickCond(kind)(first());
}
export function ByKey(key: keyof typeof cells) {
  return pickKey(key)(first());
}
export function Returns(kind: string) {
  return pickReturns(kind)(first());
}
export function Overloaded() {
  return overloaded('author')(first());
}
export function Method() {
  return new Holder(author).get()(first());
}
export function Curried(big: boolean) {
  return curried(big)(first());
}
export function ThroughConst(kind: string) {
  const cell = pickCond(kind);
  return cell(first());
}

// What a call returns.
function chooser(big: boolean) {
  return big ? first : second;
}
const getters = { first, second };
let later = first;
export function setLater() {
  later = second;
}
function typed(get: typeof first) {
  return get().text;
}

export function ReturnedGetter(big: boolean) {
  return chooser(big)().text;
}
export function GetterByKey(key: keyof typeof getters) {
  return getters[key]().text;
}
export function ReassignedGetter() {
  return later().text;
}
export function TypedGetter() {
  return typed(second);
}
export function LocalGetter(big: boolean) {
  let get = first;
  if (big) get = second;
  return get().text;
}
