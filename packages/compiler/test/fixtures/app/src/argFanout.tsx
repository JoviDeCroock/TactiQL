import { startQuery, type Todo } from './graphql';

// Every level passes two parts of its props on: the paths double with each level.
type Tree = { s?: boolean; a?: Tree; b?: Tree };

function L0(todo: Todo, p?: Tree) {
  return p?.s && todo.text;
}

function L1(todo: Todo, p?: Tree) {
  return [L0(todo, p?.a), L0(todo, p?.b)];
}

function L2(todo: Todo, p?: Tree) {
  return [L1(todo, p?.a), L1(todo, p?.b)];
}

function L3(todo: Todo, p?: Tree) {
  return [L2(todo, p?.a), L2(todo, p?.b)];
}

function L4(todo: Todo, p?: Tree) {
  return [L3(todo, p?.a), L3(todo, p?.b)];
}

function L5(todo: Todo, p?: Tree) {
  return [L4(todo, p?.a), L4(todo, p?.b)];
}

function L6(todo: Todo, p?: Tree) {
  return [L5(todo, p?.a), L5(todo, p?.b)];
}

function L7(todo: Todo, p?: Tree) {
  return [L6(todo, p?.a), L6(todo, p?.b)];
}

function L8(todo: Todo, p?: Tree) {
  return [L7(todo, p?.a), L7(todo, p?.b)];
}

function L9(todo: Todo, p?: Tree) {
  return [L8(todo, p?.a), L8(todo, p?.b)];
}

function L10(todo: Todo, p?: Tree) {
  return [L9(todo, p?.a), L9(todo, p?.b)];
}

function L11(todo: Todo, p?: Tree) {
  return [L10(todo, p?.a), L10(todo, p?.b)];
}

function L12(todo: Todo, p?: Tree) {
  return [L11(todo, p?.a), L11(todo, p?.b)];
}

function L13(todo: Todo, p?: Tree) {
  return [L12(todo, p?.a), L12(todo, p?.b)];
}

function L14(todo: Todo, p?: Tree) {
  return [L13(todo, p?.a), L13(todo, p?.b)];
}

export function FanOut(props: { tree?: Tree }) {
  const todo = startQuery().todo({ id: '1' });
  return todo && L14(todo, props.tree);
}
