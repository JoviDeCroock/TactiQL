import { get, map } from 'lodash';
import { startQuery } from '../graphql';

// Each holder the code makes around the data, by each way of writing a path into it: the path selects the field it
// reaches past the holder, or the compiler says it cannot follow it. One that does neither is a field missing at run time.
const field = 'name' as const;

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
