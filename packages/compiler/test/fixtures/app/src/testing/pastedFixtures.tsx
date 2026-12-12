import { mock } from '@tactiql/runtime/testing';
import type { Todo } from '../graphql';
import { Card } from './Card';
import { Rows } from './printed';

// Printed fixtures pasted as the prop they are printed for, and the forms a test builds
// them in (review F14): each selects nothing.
const one = mock<Todo>({ text: 'One', comments: [], author: { name: 'name' } });
const list = [mock<Todo>({ text: 'Two', comments: [], author: { name: 'name' } })];
const typed: Todo[] = [one];
const flag = Math.random() > 2;

function makeTodo(text: string) {
  return mock<Todo>({ text, comments: [], author: { name: 'name' } });
}
const makeTodos = (count: number) => Array.from({ length: count }, (_, index) => makeTodo(`todo ${index}`));

export const pasted = [
  <Rows todos={[mock<Todo>({ text: 'text', author: { name: 'name' } })]} />,
  <Rows todos={[mock<Todo>({ text: 'a', author: { name: 'name' } }), mock<Todo>({ text: 'b', author: { name: 'name' } })]} />,
  <Rows todos={list} />,
  <Rows todos={typed} />,
  <Rows todos={[one]} />,
  <Rows todos={[...list, one]} />,
  <Rows todos={flag ? list : []} />,
  <Rows todos={[makeTodo('helper')]} />,
  <Rows todos={makeTodos(2)} />,
  <Card todo={makeTodo('helper')} />,
  <Card {...{ todo: one }} />,
  <Card todo={flag ? one : makeTodo('other')} />,
  Rows({ todos: [mock<Todo>({ text: 'text', author: { name: 'name' } })] }),
];

const props = { todo: makeTodo('props') };
export const spread = [<Card {...props} />, <Card {...{ todo: mock<Todo>({ text: 'x', comments: [] }) }} />];
