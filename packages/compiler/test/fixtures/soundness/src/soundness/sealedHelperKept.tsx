import { columnsOf, useGrid, type Columns } from 'row-grid';
import { startQuery, type Todo } from '../graphql';
import { exportedHelper } from './sealedHelperFill';

// A helper of a library that some code hands rows to keeps them, as far as the compiler can tell: it is not taken to
// hold no data (`sealedHelper`), and what is read of the rows it gives back is selected or said, never left out. One
// export for each way the helper is not one no code hands data to.

// Exported: another module fills it (sealedHelperFill.tsx).
export function Exported() {
  return exportedHelper.rows()[0]?.text;
}

// A `let`, given rows where it is set again.
let reassigned = columnsOf<Todo>();
export function Reassigned() {
  const todos = startQuery().todos({ limit: 3 });
  reassigned = columnsOf(todos);
  return reassigned.rows()[0]?.text;
}

// Handed whole to a function of the project that fills it.
const handed = columnsOf<Todo>();
function fill(helper: Columns<Todo>, items: readonly Todo[]) {
  helper.add(...items);
}
export function Handed() {
  const todos = startQuery().todos({ limit: 3 });
  fill(handed, todos);
  return handed.rows()[0]?.text;
}

// Kept in an object, and filled through it.
const stored = columnsOf<Todo>();
const box = { stored };
export function Stored() {
  const todos = startQuery().todos({ limit: 3 });
  box.stored.add(...todos);
  return stored.rows()[0]?.text;
}

// Returned by a function, and filled where it is returned.
const returned = columnsOf<Todo>();
function helperOf() {
  return returned;
}
export function Returned() {
  const todos = startQuery().todos({ limit: 3 });
  helperOf().add(...todos);
  return returned.rows()[0]?.text;
}

// A method of it given rows after it is made.
const later = columnsOf<Todo>();
export function Later() {
  const todos = startQuery().todos({ limit: 3 });
  later.add(todos[0]!);
  return later.rows()[0]?.text;
}

// Given rows by a spread.
const spread = columnsOf<Todo>();
export function Spread() {
  const todos = startQuery().todos({ limit: 3 });
  spread.add(...todos);
  return spread.rows()[0]?.text;
}

// Given a function that names rows declared outside it.
const closed = columnsOf<Todo>();
export function Closed() {
  const todos = startQuery().todos({ limit: 3 });
  closed.from(() => todos);
  return closed.rows()[0]?.text;
}

// Made by a function of the project around the package's call, which fills it.
const kept: Todo[] = [];
function makeHelper() {
  const helper = columnsOf<Todo>();
  helper.add(...kept);
  return helper;
}
const wrapped = makeHelper();
export function Wrapped() {
  const todos = startQuery().todos({ limit: 3 });
  kept.push(...todos);
  return wrapped.rows()[0]?.text;
}

// Made with rows in the call that makes it.
export function MadeWith() {
  const todos = startQuery().todos({ limit: 3 });
  const helper = columnsOf(todos);
  return helper.rows()[0]?.text;
}

// Filled from a function handed to it that also names the rows.
const nested = columnsOf<Todo>();
export function Nested() {
  const todos = startQuery().todos({ limit: 3 });
  const columns = [nested.column({ render: () => nested.add(...todos) })];
  useGrid({ items: todos, columns });
  return nested.rows()[0]?.text;
}

// What one of its methods returns is given rows.
const parent = columnsOf<Todo>();
export function Grouped() {
  const todos = startQuery().todos({ limit: 3 });
  const group = parent.group();
  group.add(...todos);
  return group.rows()[0]?.text;
}

// Its callbacks are called with the rows it keeps.
const visited = columnsOf<Todo>();
export function Visited() {
  const todos = startQuery().todos({ limit: 3 });
  visited.add(...todos);
  const texts: string[] = [];
  visited.each((todo) => texts.push(todo.text));
  return texts;
}

// The same, with the helper made in the component.
export function LaterInside() {
  const todos = startQuery().todos({ limit: 3 });
  const helper = columnsOf<Todo>();
  helper.add(todos[0]!);
  return helper.rows()[0]?.text;
}

export function ClosedInside() {
  const todos = startQuery().todos({ limit: 3 });
  const helper = columnsOf<Todo>();
  helper.from(() => todos);
  return helper.rows()[0]?.text;
}

export function HandedInside() {
  const todos = startQuery().todos({ limit: 3 });
  const helper = columnsOf<Todo>();
  fill(helper, todos);
  return helper.rows()[0]?.text;
}

export function StoredInside() {
  const todos = startQuery().todos({ limit: 3 });
  const helper = columnsOf<Todo>();
  const holder = { helper };
  holder.helper.add(...todos);
  return helper.rows()[0]?.text;
}

export function GroupedInside() {
  const todos = startQuery().todos({ limit: 3 });
  const helper = columnsOf<Todo>();
  const group = helper.group();
  group.add(...todos);
  return helper.rows()[0]?.text;
}

export function VisitedInside() {
  const todos = startQuery().todos({ limit: 3 });
  const helper = columnsOf<Todo>();
  helper.add(...todos);
  const texts: string[] = [];
  helper.each((todo) => texts.push(todo.text));
  return texts;
}

export function NestedInside() {
  const todos = startQuery().todos({ limit: 3 });
  const helper = columnsOf<Todo>();
  const columns = [helper.column({ render: () => helper.add(...todos) })];
  useGrid({ items: todos, columns });
  return helper.rows()[0]?.text;
}

// Read through a list it gives back, and the callbacks of that list.
export function GroupedMapped() {
  const todos = startQuery().todos({ limit: 3 });
  const group = parent.group();
  group.add(...todos);
  const rows = group.rows();
  return rows.map((todo) => todo.text);
}

export function GroupedFirst() {
  const todos = startQuery().todos({ limit: 3 });
  const helper = columnsOf<Todo>();
  const group = helper.group();
  group.add(...todos);
  const [first] = group.rows();
  return first?.done;
}

export function GroupedVisited() {
  const todos = startQuery().todos({ limit: 3 });
  const helper = columnsOf<Todo>();
  const group = helper.group();
  group.add(...todos);
  const texts: string[] = [];
  group.each((todo) => texts.push(todo.text));
  return texts;
}

export function LaterMapped() {
  const todos = startQuery().todos({ limit: 3 });
  const helper = columnsOf<Todo>();
  helper.add(...todos);
  return helper.rows().map((todo) => todo.text);
}

// Read straight off the helper.
export function Current() {
  const todos = startQuery().todos({ limit: 3 });
  const helper = columnsOf<Todo>();
  helper.add(...todos);
  return helper.current?.text;
}
