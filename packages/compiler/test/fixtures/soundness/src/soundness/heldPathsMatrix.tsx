import { get, map } from 'lodash';
import { useMemo, useState } from 'react';
import { startQuery, type Todo } from '../graphql';

// Each holder the code makes around the data, by each way of writing a path into it: the path selects the field it
// reaches past the holder, or the compiler says it cannot follow it. One that does neither is a field missing at run time.
const field = 'name' as const;

function heldPathsMade(list: readonly Todo[]) {
  return { data: { list } };
}

class HeldPathsRows {
  constructor(readonly list: readonly Todo[]) {}
}

export function HeldBoxLiteral() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get({ row: todo }, 'row.author.name'))}</>;
}

export function HeldBoxDigits() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get({ row: todo }, 'row.author.todos.0.text'))}</>;
}

export function HeldBoxBrackets() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get({ row: todo }, 'row.author.todos[0].text'))}</>;
}

export function HeldBoxArray() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get({ row: todo }, ['row', 'author', 'name']))}</>;
}

export function HeldBoxTemplate() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get({ row: todo }, `row.author.${field}`))}</>;
}

export function HeldBoxRuntime({ prefix }: { prefix: string }) {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get({ row: todo }, prefix + '.author.name'))}</>;
}

export function HeldBoxIteratee() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(map({ row: todo }, 'author.name'))}</>;
}

export function HeldNestedLiteral() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get({ outer: { row: todo } }, 'outer.row.author.name'))}</>;
}

export function HeldNestedDigits() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get({ outer: { row: todo } }, 'outer.row.author.todos.0.text'))}</>;
}

export function HeldNestedBrackets() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get({ outer: { row: todo } }, 'outer.row.author.todos[0].text'))}</>;
}

export function HeldNestedArray() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get({ outer: { row: todo } }, ['outer', 'row', 'author', 'name']))}</>;
}

export function HeldNestedTemplate() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get({ outer: { row: todo } }, `outer.row.author.${field}`))}</>;
}

export function HeldNestedRuntime({ prefix }: { prefix: string }) {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get({ outer: { row: todo } }, prefix + '.author.name'))}</>;
}

export function HeldNestedIteratee() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(map({ outer: { row: todo } }, 'row.author.name'))}</>;
}

export function HeldTupleLiteral() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get([1, { row: todo }] as const, '1.row.author.name'))}</>;
}

export function HeldTupleDigits() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get([1, { row: todo }] as const, '1.row.author.todos.0.text'))}</>;
}

export function HeldTupleBrackets() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get([1, { row: todo }] as const, '[1].row.author.todos[0].text'))}</>;
}

export function HeldTupleArray() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get([1, { row: todo }] as const, [1, 'row', 'author', 'name']))}</>;
}

export function HeldTupleTemplate() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get([1, { row: todo }] as const, `1.row.author.${field}`))}</>;
}

export function HeldTupleRuntime({ prefix }: { prefix: string }) {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(get([1, { row: todo }] as const, prefix + '.author.name'))}</>;
}

export function HeldTupleIteratee() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{String(map([1, { row: todo }] as const, 'row.author.name'))}</>;
}

export function HeldRowsLiteral() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.map((todo) => ({ row: todo }));
  return <>{String(get(rows, '0.row.author.name'))}</>;
}

export function HeldRowsDigits() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.map((todo) => ({ row: todo }));
  return <>{String(get(rows, '0.row.author.todos.0.text'))}</>;
}

export function HeldRowsBrackets() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.map((todo) => ({ row: todo }));
  return <>{String(get(rows, '[0].row.author.todos[0].text'))}</>;
}

export function HeldRowsArray() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.map((todo) => ({ row: todo }));
  return <>{String(get(rows, [0, 'row', 'author', 'name']))}</>;
}

export function HeldRowsTemplate() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.map((todo) => ({ row: todo }));
  return <>{String(get(rows, `0.row.author.${field}`))}</>;
}

export function HeldRowsRuntime({ prefix }: { prefix: string }) {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.map((todo) => ({ row: todo }));
  return <>{String(get(rows, prefix + '.author.name'))}</>;
}

export function HeldRowsIteratee() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.map((todo) => ({ row: todo }));
  return <>{String(map(rows, 'row.author.name'))}</>;
}

export function HeldSpreadLiteral() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = [...todos.map((todo) => ({ row: todo }))];
  return <>{String(get(rows, '0.row.author.name'))}</>;
}

export function HeldSpreadDigits() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = [...todos.map((todo) => ({ row: todo }))];
  return <>{String(get(rows, '0.row.author.todos.0.text'))}</>;
}

export function HeldSpreadBrackets() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = [...todos.map((todo) => ({ row: todo }))];
  return <>{String(get(rows, '[0].row.author.todos[0].text'))}</>;
}

export function HeldSpreadArray() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = [...todos.map((todo) => ({ row: todo }))];
  return <>{String(get(rows, [0, 'row', 'author', 'name']))}</>;
}

export function HeldSpreadTemplate() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = [...todos.map((todo) => ({ row: todo }))];
  return <>{String(get(rows, `0.row.author.${field}`))}</>;
}

export function HeldSpreadRuntime({ prefix }: { prefix: string }) {
  const todos = startQuery().todos({ limit: 2 });
  const rows = [...todos.map((todo) => ({ row: todo }))];
  return <>{String(get(rows, prefix + '.author.name'))}</>;
}

export function HeldSpreadIteratee() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = [...todos.map((todo) => ({ row: todo }))];
  return <>{String(map(rows, 'row.author.name'))}</>;
}

export function HeldEntriesLiteral() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = Object.fromEntries(todos.map((todo) => [todo.id, { row: todo }]));
  return <>{String(get(rows, '1.row.author.name'))}</>;
}

export function HeldEntriesDigits() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = Object.fromEntries(todos.map((todo) => [todo.id, { row: todo }]));
  return <>{String(get(rows, '1.row.author.todos.0.text'))}</>;
}

export function HeldEntriesBrackets() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = Object.fromEntries(todos.map((todo) => [todo.id, { row: todo }]));
  return <>{String(get(rows, '[1].row.author.todos[0].text'))}</>;
}

export function HeldEntriesArray() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = Object.fromEntries(todos.map((todo) => [todo.id, { row: todo }]));
  return <>{String(get(rows, [1, 'row', 'author', 'name']))}</>;
}

export function HeldEntriesTemplate() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = Object.fromEntries(todos.map((todo) => [todo.id, { row: todo }]));
  return <>{String(get(rows, `1.row.author.${field}`))}</>;
}

export function HeldEntriesRuntime({ prefix }: { prefix: string }) {
  const todos = startQuery().todos({ limit: 2 });
  const rows = Object.fromEntries(todos.map((todo) => [todo.id, { row: todo }]));
  return <>{String(get(rows, prefix + '.author.name'))}</>;
}

export function HeldEntriesIteratee() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = Object.fromEntries(todos.map((todo) => [todo.id, { row: todo }]));
  return <>{String(map(rows, 'row.author.name'))}</>;
}

export function HeldMapValuesLiteral() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = new Map(todos.map((todo) => [todo.id, { row: todo }]));
  return <>{String(get([...rows.values()], '0.row.author.name'))}</>;
}

export function HeldMapValuesDigits() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = new Map(todos.map((todo) => [todo.id, { row: todo }]));
  return <>{String(get([...rows.values()], '0.row.author.todos.0.text'))}</>;
}

export function HeldMapValuesBrackets() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = new Map(todos.map((todo) => [todo.id, { row: todo }]));
  return <>{String(get([...rows.values()], '[0].row.author.todos[0].text'))}</>;
}

export function HeldMapValuesArray() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = new Map(todos.map((todo) => [todo.id, { row: todo }]));
  return <>{String(get([...rows.values()], [0, 'row', 'author', 'name']))}</>;
}

export function HeldMapValuesTemplate() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = new Map(todos.map((todo) => [todo.id, { row: todo }]));
  return <>{String(get([...rows.values()], `0.row.author.${field}`))}</>;
}

export function HeldMapValuesRuntime({ prefix }: { prefix: string }) {
  const todos = startQuery().todos({ limit: 2 });
  const rows = new Map(todos.map((todo) => [todo.id, { row: todo }]));
  return <>{String(get([...rows.values()], prefix + '.author.name'))}</>;
}

export function HeldMapValuesIteratee() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = new Map(todos.map((todo) => [todo.id, { row: todo }]));
  return <>{String(map([...rows.values()], 'row.author.name'))}</>;
}

export function HeldGroupByLiteral() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = Object.groupBy(todos, (todo) => todo.id);
  return <>{String(get(rows, 'a.0.author.name'))}</>;
}

export function HeldGroupByDigits() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = Object.groupBy(todos, (todo) => todo.id);
  return <>{String(get(rows, 'a.0.author.todos.0.text'))}</>;
}

export function HeldGroupByBrackets() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = Object.groupBy(todos, (todo) => todo.id);
  return <>{String(get(rows, 'a[0].author.todos[0].text'))}</>;
}

export function HeldGroupByArray() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = Object.groupBy(todos, (todo) => todo.id);
  return <>{String(get(rows, ['a', 0, 'author', 'name']))}</>;
}

export function HeldGroupByTemplate() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = Object.groupBy(todos, (todo) => todo.id);
  return <>{String(get(rows, `a.0.author.${field}`))}</>;
}

export function HeldGroupByRuntime({ prefix }: { prefix: string }) {
  const todos = startQuery().todos({ limit: 2 });
  const rows = Object.groupBy(todos, (todo) => todo.id);
  return <>{String(get(rows, prefix + '.author.name'))}</>;
}

export function HeldGroupByIteratee() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = Object.groupBy(todos, (todo) => todo.id);
  return <>{String(map(rows, '0.author.name'))}</>;
}

export function HeldMapGroupByLiteral() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = Map.groupBy(todos, (todo) => todo.id);
  return <>{String(get(rows.get('a'), '0.author.name'))}</>;
}

export function HeldMapGroupByDigits() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = Map.groupBy(todos, (todo) => todo.id);
  return <>{String(get(rows.get('a'), '0.author.todos.0.text'))}</>;
}

export function HeldMapGroupByBrackets() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = Map.groupBy(todos, (todo) => todo.id);
  return <>{String(get(rows.get('a'), '[0].author.todos[0].text'))}</>;
}

export function HeldMapGroupByArray() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = Map.groupBy(todos, (todo) => todo.id);
  return <>{String(get(rows.get('a'), [0, 'author', 'name']))}</>;
}

export function HeldMapGroupByTemplate() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = Map.groupBy(todos, (todo) => todo.id);
  return <>{String(get(rows.get('a'), `0.author.${field}`))}</>;
}

export function HeldMapGroupByRuntime({ prefix }: { prefix: string }) {
  const todos = startQuery().todos({ limit: 2 });
  const rows = Map.groupBy(todos, (todo) => todo.id);
  return <>{String(get(rows.get('a'), prefix + '.author.name'))}</>;
}

export function HeldMapGroupByIteratee() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = Map.groupBy(todos, (todo) => todo.id);
  return <>{String(map(rows.get('a'), 'author.name'))}</>;
}

export function HeldObjectEntriesLiteral() {
  const todo = startQuery().todo({ id: '1' })!;
  const rows = Object.entries({ first: todo });
  return <>{String(get(rows, '0.1.author.name'))}</>;
}

export function HeldObjectEntriesDigits() {
  const todo = startQuery().todo({ id: '1' })!;
  const rows = Object.entries({ first: todo });
  return <>{String(get(rows, '0.1.author.todos.0.text'))}</>;
}

export function HeldObjectEntriesBrackets() {
  const todo = startQuery().todo({ id: '1' })!;
  const rows = Object.entries({ first: todo });
  return <>{String(get(rows, '[0][1].author.todos[0].text'))}</>;
}

export function HeldObjectEntriesArray() {
  const todo = startQuery().todo({ id: '1' })!;
  const rows = Object.entries({ first: todo });
  return <>{String(get(rows, [0, 1, 'author', 'name']))}</>;
}

export function HeldObjectEntriesTemplate() {
  const todo = startQuery().todo({ id: '1' })!;
  const rows = Object.entries({ first: todo });
  return <>{String(get(rows, `0.1.author.${field}`))}</>;
}

export function HeldObjectEntriesRuntime({ prefix }: { prefix: string }) {
  const todo = startQuery().todo({ id: '1' })!;
  const rows = Object.entries({ first: todo });
  return <>{String(get(rows, prefix + '.author.name'))}</>;
}

export function HeldObjectEntriesIteratee() {
  const todo = startQuery().todo({ id: '1' })!;
  const rows = Object.entries({ first: todo });
  return <>{String(map(rows, '1.author.name'))}</>;
}

export function HeldTwoDeepLiteral() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = { ui: { open: true }, data: { list: todos } };
  return <>{String(get(rows, 'data.list.0.author.name'))}</>;
}

export function HeldTwoDeepDigits() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = { ui: { open: true }, data: { list: todos } };
  return <>{String(get(rows, 'data.list.0.author.todos.0.text'))}</>;
}

export function HeldTwoDeepBrackets() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = { ui: { open: true }, data: { list: todos } };
  return <>{String(get(rows, 'data.list[0].author.todos[0].text'))}</>;
}

export function HeldTwoDeepArray() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = { ui: { open: true }, data: { list: todos } };
  return <>{String(get(rows, ['data', 'list', 0, 'author', 'name']))}</>;
}

export function HeldTwoDeepTemplate() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = { ui: { open: true }, data: { list: todos } };
  return <>{String(get(rows, `data.list.0.author.${field}`))}</>;
}

export function HeldTwoDeepRuntime({ prefix }: { prefix: string }) {
  const todos = startQuery().todos({ limit: 2 });
  const rows = { ui: { open: true }, data: { list: todos } };
  return <>{String(get(rows, prefix + '.author.name'))}</>;
}

export function HeldTwoDeepIteratee() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = { ui: { open: true }, data: { list: todos } };
  return <>{String(map(rows, 'list.0.author.name'))}</>;
}

export function HeldThreeDeepLiteral() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = { a: { b: { list: todos } } };
  return <>{String(get(rows, 'a.b.list.0.author.name'))}</>;
}

export function HeldThreeDeepDigits() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = { a: { b: { list: todos } } };
  return <>{String(get(rows, 'a.b.list.0.author.todos.0.text'))}</>;
}

export function HeldThreeDeepBrackets() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = { a: { b: { list: todos } } };
  return <>{String(get(rows, 'a.b.list[0].author.todos[0].text'))}</>;
}

export function HeldThreeDeepArray() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = { a: { b: { list: todos } } };
  return <>{String(get(rows, ['a', 'b', 'list', 0, 'author', 'name']))}</>;
}

export function HeldThreeDeepTemplate() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = { a: { b: { list: todos } } };
  return <>{String(get(rows, `a.b.list.0.author.${field}`))}</>;
}

export function HeldThreeDeepRuntime({ prefix }: { prefix: string }) {
  const todos = startQuery().todos({ limit: 2 });
  const rows = { a: { b: { list: todos } } };
  return <>{String(get(rows, prefix + '.author.name'))}</>;
}

export function HeldThreeDeepIteratee() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = { a: { b: { list: todos } } };
  return <>{String(map(rows, 'b.list.0.author.name'))}</>;
}

export function HeldReturnedLiteral() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = heldPathsMade(todos);
  return <>{String(get(rows, 'data.list.0.author.name'))}</>;
}

export function HeldReturnedDigits() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = heldPathsMade(todos);
  return <>{String(get(rows, 'data.list.0.author.todos.0.text'))}</>;
}

export function HeldReturnedBrackets() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = heldPathsMade(todos);
  return <>{String(get(rows, 'data.list[0].author.todos[0].text'))}</>;
}

export function HeldReturnedArray() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = heldPathsMade(todos);
  return <>{String(get(rows, ['data', 'list', 0, 'author', 'name']))}</>;
}

export function HeldReturnedTemplate() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = heldPathsMade(todos);
  return <>{String(get(rows, `data.list.0.author.${field}`))}</>;
}

export function HeldReturnedRuntime({ prefix }: { prefix: string }) {
  const todos = startQuery().todos({ limit: 2 });
  const rows = heldPathsMade(todos);
  return <>{String(get(rows, prefix + '.author.name'))}</>;
}

export function HeldReturnedIteratee() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = heldPathsMade(todos);
  return <>{String(map(rows, 'list.0.author.name'))}</>;
}

export function HeldStateLiteral() {
  const todos = startQuery().todos({ limit: 2 });
  const [rows] = useState({ data: { list: todos } });
  return <>{String(get(rows, 'data.list.0.author.name'))}</>;
}

export function HeldStateDigits() {
  const todos = startQuery().todos({ limit: 2 });
  const [rows] = useState({ data: { list: todos } });
  return <>{String(get(rows, 'data.list.0.author.todos.0.text'))}</>;
}

export function HeldStateBrackets() {
  const todos = startQuery().todos({ limit: 2 });
  const [rows] = useState({ data: { list: todos } });
  return <>{String(get(rows, 'data.list[0].author.todos[0].text'))}</>;
}

export function HeldStateArray() {
  const todos = startQuery().todos({ limit: 2 });
  const [rows] = useState({ data: { list: todos } });
  return <>{String(get(rows, ['data', 'list', 0, 'author', 'name']))}</>;
}

export function HeldStateTemplate() {
  const todos = startQuery().todos({ limit: 2 });
  const [rows] = useState({ data: { list: todos } });
  return <>{String(get(rows, `data.list.0.author.${field}`))}</>;
}

export function HeldStateRuntime({ prefix }: { prefix: string }) {
  const todos = startQuery().todos({ limit: 2 });
  const [rows] = useState({ data: { list: todos } });
  return <>{String(get(rows, prefix + '.author.name'))}</>;
}

export function HeldStateIteratee() {
  const todos = startQuery().todos({ limit: 2 });
  const [rows] = useState({ data: { list: todos } });
  return <>{String(map(rows, 'list.0.author.name'))}</>;
}

export function HeldInstanceLiteral() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = new HeldPathsRows(todos);
  return <>{String(get(rows, 'list.0.author.name'))}</>;
}

export function HeldInstanceDigits() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = new HeldPathsRows(todos);
  return <>{String(get(rows, 'list.0.author.todos.0.text'))}</>;
}

export function HeldInstanceBrackets() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = new HeldPathsRows(todos);
  return <>{String(get(rows, 'list[0].author.todos[0].text'))}</>;
}

export function HeldInstanceArray() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = new HeldPathsRows(todos);
  return <>{String(get(rows, ['list', 0, 'author', 'name']))}</>;
}

export function HeldInstanceTemplate() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = new HeldPathsRows(todos);
  return <>{String(get(rows, `list.0.author.${field}`))}</>;
}

export function HeldInstanceRuntime({ prefix }: { prefix: string }) {
  const todos = startQuery().todos({ limit: 2 });
  const rows = new HeldPathsRows(todos);
  return <>{String(get(rows, prefix + '.author.name'))}</>;
}

export function HeldInstanceIteratee() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = new HeldPathsRows(todos);
  return <>{String(map(rows.list, 'author.name'))}</>;
}

export function HeldListsLiteral() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.map((todo) => [todo]);
  return <>{String(get(rows, '0.0.author.name'))}</>;
}

export function HeldListsDigits() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.map((todo) => [todo]);
  return <>{String(get(rows, '0.0.author.todos.0.text'))}</>;
}

export function HeldListsBrackets() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.map((todo) => [todo]);
  return <>{String(get(rows, '[0][0].author.todos[0].text'))}</>;
}

export function HeldListsArray() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.map((todo) => [todo]);
  return <>{String(get(rows, [0, 0, 'author', 'name']))}</>;
}

export function HeldListsTemplate() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.map((todo) => [todo]);
  return <>{String(get(rows, `0.0.author.${field}`))}</>;
}

export function HeldListsRuntime({ prefix }: { prefix: string }) {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.map((todo) => [todo]);
  return <>{String(get(rows, prefix + '.author.name'))}</>;
}

export function HeldListsIteratee() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.map((todo) => [todo]);
  return <>{String(map(rows, '0.author.name'))}</>;
}

export function HeldMapGetLiteral() {
  const todo = startQuery().todo({ id: '1' })!;
  const rows = new Map([['a', { row: todo }]]);
  return <>{String(get(rows.get('a'), 'row.author.name'))}</>;
}

export function HeldMapGetDigits() {
  const todo = startQuery().todo({ id: '1' })!;
  const rows = new Map([['a', { row: todo }]]);
  return <>{String(get(rows.get('a'), 'row.author.todos.0.text'))}</>;
}

export function HeldMapGetBrackets() {
  const todo = startQuery().todo({ id: '1' })!;
  const rows = new Map([['a', { row: todo }]]);
  return <>{String(get(rows.get('a'), 'row.author.todos[0].text'))}</>;
}

export function HeldMapGetArray() {
  const todo = startQuery().todo({ id: '1' })!;
  const rows = new Map([['a', { row: todo }]]);
  return <>{String(get(rows.get('a'), ['row', 'author', 'name']))}</>;
}

export function HeldMapGetTemplate() {
  const todo = startQuery().todo({ id: '1' })!;
  const rows = new Map([['a', { row: todo }]]);
  return <>{String(get(rows.get('a'), `row.author.${field}`))}</>;
}

export function HeldMapGetRuntime({ prefix }: { prefix: string }) {
  const todo = startQuery().todo({ id: '1' })!;
  const rows = new Map([['a', { row: todo }]]);
  return <>{String(get(rows.get('a'), prefix + '.author.name'))}</>;
}

export function HeldMapGetIteratee() {
  const todo = startQuery().todo({ id: '1' })!;
  const rows = new Map([['a', { row: todo }]]);
  return <>{String(map(rows.get('a'), 'author.name'))}</>;
}

export function HeldCloneLiteral() {
  const todo = startQuery().todo({ id: '1' })!;
  const rows = structuredClone({ row: todo });
  return <>{String(get(rows, 'row.author.name'))}</>;
}

export function HeldCloneDigits() {
  const todo = startQuery().todo({ id: '1' })!;
  const rows = structuredClone({ row: todo });
  return <>{String(get(rows, 'row.author.todos.0.text'))}</>;
}

export function HeldCloneBrackets() {
  const todo = startQuery().todo({ id: '1' })!;
  const rows = structuredClone({ row: todo });
  return <>{String(get(rows, 'row.author.todos[0].text'))}</>;
}

export function HeldCloneArray() {
  const todo = startQuery().todo({ id: '1' })!;
  const rows = structuredClone({ row: todo });
  return <>{String(get(rows, ['row', 'author', 'name']))}</>;
}

export function HeldCloneTemplate() {
  const todo = startQuery().todo({ id: '1' })!;
  const rows = structuredClone({ row: todo });
  return <>{String(get(rows, `row.author.${field}`))}</>;
}

export function HeldCloneRuntime({ prefix }: { prefix: string }) {
  const todo = startQuery().todo({ id: '1' })!;
  const rows = structuredClone({ row: todo });
  return <>{String(get(rows, prefix + '.author.name'))}</>;
}

export function HeldCloneIteratee() {
  const todo = startQuery().todo({ id: '1' })!;
  const rows = structuredClone({ row: todo });
  return <>{String(map(rows, 'author.name'))}</>;
}

export function HeldCopiedLiteral() {
  const todo = startQuery().todo({ id: '1' })!;
  const box = { data: { row: todo } };
  const rows = { ...box, n: 1 };
  return <>{String(get(rows, 'data.row.author.name'))}</>;
}

export function HeldCopiedDigits() {
  const todo = startQuery().todo({ id: '1' })!;
  const box = { data: { row: todo } };
  const rows = { ...box, n: 1 };
  return <>{String(get(rows, 'data.row.author.todos.0.text'))}</>;
}

export function HeldCopiedBrackets() {
  const todo = startQuery().todo({ id: '1' })!;
  const box = { data: { row: todo } };
  const rows = { ...box, n: 1 };
  return <>{String(get(rows, 'data.row.author.todos[0].text'))}</>;
}

export function HeldCopiedArray() {
  const todo = startQuery().todo({ id: '1' })!;
  const box = { data: { row: todo } };
  const rows = { ...box, n: 1 };
  return <>{String(get(rows, ['data', 'row', 'author', 'name']))}</>;
}

export function HeldCopiedTemplate() {
  const todo = startQuery().todo({ id: '1' })!;
  const box = { data: { row: todo } };
  const rows = { ...box, n: 1 };
  return <>{String(get(rows, `data.row.author.${field}`))}</>;
}

export function HeldCopiedRuntime({ prefix }: { prefix: string }) {
  const todo = startQuery().todo({ id: '1' })!;
  const box = { data: { row: todo } };
  const rows = { ...box, n: 1 };
  return <>{String(get(rows, prefix + '.author.name'))}</>;
}

export function HeldCopiedIteratee() {
  const todo = startQuery().todo({ id: '1' })!;
  const box = { data: { row: todo } };
  const rows = { ...box, n: 1 };
  return <>{String(map(rows, 'row.author.name'))}</>;
}

export function HeldReducedLiteral() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.reduce((all, todo) => ({ ...all, [todo.id]: { row: todo } }), {} as Record<string, { row: Todo }>);
  return <>{String(get(rows, 'a.row.author.name'))}</>;
}

export function HeldReducedDigits() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.reduce((all, todo) => ({ ...all, [todo.id]: { row: todo } }), {} as Record<string, { row: Todo }>);
  return <>{String(get(rows, 'a.row.author.todos.0.text'))}</>;
}

export function HeldReducedBrackets() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.reduce((all, todo) => ({ ...all, [todo.id]: { row: todo } }), {} as Record<string, { row: Todo }>);
  return <>{String(get(rows, 'a.row.author.todos[0].text'))}</>;
}

export function HeldReducedArray() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.reduce((all, todo) => ({ ...all, [todo.id]: { row: todo } }), {} as Record<string, { row: Todo }>);
  return <>{String(get(rows, ['a', 'row', 'author', 'name']))}</>;
}

export function HeldReducedTemplate() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.reduce((all, todo) => ({ ...all, [todo.id]: { row: todo } }), {} as Record<string, { row: Todo }>);
  return <>{String(get(rows, `a.row.author.${field}`))}</>;
}

export function HeldReducedRuntime({ prefix }: { prefix: string }) {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.reduce((all, todo) => ({ ...all, [todo.id]: { row: todo } }), {} as Record<string, { row: Todo }>);
  return <>{String(get(rows, prefix + '.author.name'))}</>;
}

export function HeldReducedIteratee() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos.reduce((all, todo) => ({ ...all, [todo.id]: { row: todo } }), {} as Record<string, { row: Todo }>);
  return <>{String(map(rows, 'row.author.name'))}</>;
}

export function HeldMemoLiteral() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = useMemo(() => ({ data: { list: todos } }), [todos]);
  return <>{String(get(rows, 'data.list.0.author.name'))}</>;
}

export function HeldMemoDigits() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = useMemo(() => ({ data: { list: todos } }), [todos]);
  return <>{String(get(rows, 'data.list.0.author.todos.0.text'))}</>;
}

export function HeldMemoBrackets() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = useMemo(() => ({ data: { list: todos } }), [todos]);
  return <>{String(get(rows, 'data.list[0].author.todos[0].text'))}</>;
}

export function HeldMemoArray() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = useMemo(() => ({ data: { list: todos } }), [todos]);
  return <>{String(get(rows, ['data', 'list', 0, 'author', 'name']))}</>;
}

export function HeldMemoTemplate() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = useMemo(() => ({ data: { list: todos } }), [todos]);
  return <>{String(get(rows, `data.list.0.author.${field}`))}</>;
}

export function HeldMemoRuntime({ prefix }: { prefix: string }) {
  const todos = startQuery().todos({ limit: 2 });
  const rows = useMemo(() => ({ data: { list: todos } }), [todos]);
  return <>{String(get(rows, prefix + '.author.name'))}</>;
}

export function HeldMemoIteratee() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = useMemo(() => ({ data: { list: todos } }), [todos]);
  return <>{String(map(rows, 'list.0.author.name'))}</>;
}

export function HeldLetLiteral() {
  const todos = startQuery().todos({ limit: 2 });
  let rows = { data: { list: todos } };
  if (todos.length > 5) rows = { data: { list: todos.slice(1) } };
  return <>{String(get(rows, 'data.list.0.author.name'))}</>;
}

export function HeldLetDigits() {
  const todos = startQuery().todos({ limit: 2 });
  let rows = { data: { list: todos } };
  if (todos.length > 5) rows = { data: { list: todos.slice(1) } };
  return <>{String(get(rows, 'data.list.0.author.todos.0.text'))}</>;
}

export function HeldLetBrackets() {
  const todos = startQuery().todos({ limit: 2 });
  let rows = { data: { list: todos } };
  if (todos.length > 5) rows = { data: { list: todos.slice(1) } };
  return <>{String(get(rows, 'data.list[0].author.todos[0].text'))}</>;
}

export function HeldLetArray() {
  const todos = startQuery().todos({ limit: 2 });
  let rows = { data: { list: todos } };
  if (todos.length > 5) rows = { data: { list: todos.slice(1) } };
  return <>{String(get(rows, ['data', 'list', 0, 'author', 'name']))}</>;
}

export function HeldLetTemplate() {
  const todos = startQuery().todos({ limit: 2 });
  let rows = { data: { list: todos } };
  if (todos.length > 5) rows = { data: { list: todos.slice(1) } };
  return <>{String(get(rows, `data.list.0.author.${field}`))}</>;
}

export function HeldLetRuntime({ prefix }: { prefix: string }) {
  const todos = startQuery().todos({ limit: 2 });
  let rows = { data: { list: todos } };
  if (todos.length > 5) rows = { data: { list: todos.slice(1) } };
  return <>{String(get(rows, prefix + '.author.name'))}</>;
}

export function HeldLetIteratee() {
  const todos = startQuery().todos({ limit: 2 });
  let rows = { data: { list: todos } };
  if (todos.length > 5) rows = { data: { list: todos.slice(1) } };
  return <>{String(map(rows, 'list.0.author.name'))}</>;
}

export function HeldMemberLiteral() {
  const todos = startQuery().todos({ limit: 2 });
  const state = { data: { list: todos.map((todo) => ({ row: todo })) } };
  return <>{String(get(state.data.list, '0.row.author.name'))}</>;
}

export function HeldMemberDigits() {
  const todos = startQuery().todos({ limit: 2 });
  const state = { data: { list: todos.map((todo) => ({ row: todo })) } };
  return <>{String(get(state.data.list, '0.row.author.todos.0.text'))}</>;
}

export function HeldMemberBrackets() {
  const todos = startQuery().todos({ limit: 2 });
  const state = { data: { list: todos.map((todo) => ({ row: todo })) } };
  return <>{String(get(state.data.list, '[0].row.author.todos[0].text'))}</>;
}

export function HeldMemberArray() {
  const todos = startQuery().todos({ limit: 2 });
  const state = { data: { list: todos.map((todo) => ({ row: todo })) } };
  return <>{String(get(state.data.list, [0, 'row', 'author', 'name']))}</>;
}

export function HeldMemberTemplate() {
  const todos = startQuery().todos({ limit: 2 });
  const state = { data: { list: todos.map((todo) => ({ row: todo })) } };
  return <>{String(get(state.data.list, `0.row.author.${field}`))}</>;
}

export function HeldMemberRuntime({ prefix }: { prefix: string }) {
  const todos = startQuery().todos({ limit: 2 });
  const state = { data: { list: todos.map((todo) => ({ row: todo })) } };
  return <>{String(get(state.data.list, prefix + '.author.name'))}</>;
}

export function HeldMemberIteratee() {
  const todos = startQuery().todos({ limit: 2 });
  const state = { data: { list: todos.map((todo) => ({ row: todo })) } };
  return <>{String(map(state.data.list, 'row.author.name'))}</>;
}
