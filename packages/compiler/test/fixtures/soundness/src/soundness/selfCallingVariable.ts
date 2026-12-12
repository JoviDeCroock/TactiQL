import { startQuery } from '../graphql';

// A variable assigned a call of itself (`given = given(1)`), in a function that is handed an object whose functions the
// code reads: the functions it may call are what it starts with and what calling them returns (was: the compiler's
// stack overflowed, `calleeBodies` and `functionsOf` asking each other about the same call).

type Make = (n: number) => unknown;

function run(handlers: { pick: (n: number) => unknown }) {
  let given: unknown = handlers.pick;
  if (typeof given === 'function') given = (given as Make)(1);
  return given;
}

export function Picked() {
  const todo = startQuery().todo({ id: '1' })!;
  const handlers = { pick: (n: number) => (n ? todo.text : todo.done) };
  run(handlers);
  return handlers.pick(1);
}

// Handed on, not called here: what `pick` reads is still selected.
export function HandedOnly() {
  const todo = startQuery().todo({ id: '1' })!;
  const handlers = { pick: (n: number) => (n ? todo.text : todo.done) };
  return [run(handlers), handlers.pick];
}

// A function that returns a function, called through the variable twice: the one it returns is found too.
type Maker = () => unknown;

function twice(handlers: { make: () => () => unknown }) {
  let given: unknown = handlers.make;
  for (let i = 0; i < 2; i++) given = (given as Maker)();
  return given;
}

export function Twice() {
  const todo = startQuery().todo({ id: '2' })!;
  const handlers = { make: () => () => todo.text };
  twice(handlers);
  return handlers.make()();
}

// The same through a property, a parameter, two variables that call each other, a class field, a function that returns
// itself, and a call of a call: each compiles, and what `pick` reads is selected.
type H = { pick: (n: number) => unknown };


function viaProperty(handlers: H) {
  const box: { fn: unknown } = { fn: handlers.pick };
  box.fn = (box.fn as Make)(1);
  return box.fn;
}
function viaParameter(handlers: H, g: unknown = handlers.pick) {
  g = (g as Make)(1);
  return (g as Make)(2);
}
function mutual(handlers: H) {
  let a: unknown = handlers.pick;
  let b: unknown = handlers.pick;
  a = (b as Make)(1);
  b = (a as Make)(1);
  return [a, b];
}
class Holder {
  fn: unknown;
  constructor(handlers: H) { this.fn = handlers.pick; }
  step() { this.fn = (this.fn as Make)(1); return this.fn; }
}
function viaClass(handlers: H) {
  return new Holder(handlers).step();
}
function self(): unknown { return self; }
function returnsItself(handlers: H) {
  let g: unknown = handlers.pick;
  g = self;
  g = (g as () => unknown)();
  return g;
}
function nested(handlers: H) {
  let g: unknown = handlers.pick;
  g = Math.random() ? (g as Make)(1) : ((g as Make)(2) as Make)(3);
  return g;
}

export function EachShape() {
  const todo = startQuery().todo({ id: '1' })!;
  const handlers = { pick: (n: number) => (n ? todo.text : todo.done) };
  viaProperty(handlers); viaParameter(handlers); mutual(handlers); viaClass(handlers); returnsItself(handlers); nested(handlers);
  return handlers.pick(1);
}
