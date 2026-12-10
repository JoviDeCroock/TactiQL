import { startQuery, type Todo } from '../graphql';

// A function a call returns that is a function named in the project (a const, a property of an
// object written out): followed to each one it may be, whose reads are selected.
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

const first = () => startQuery().todos({ limit: 1 })[0]!;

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

export function ThroughConst(kind: string) {
  const cell = pickCond(kind);
  return cell(first());
}
