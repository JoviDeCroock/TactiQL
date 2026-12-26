import { startQuery, type Todo } from '../graphql';

// The code the messages of the data-flow errors suggest, written as they say (AP-f 2): each
// compiles and runs. (Others are next to their errors: groupingFine.ts, adhocGuardErrors.ts,
// adhocThis.ts, callbackObjects.ts; in fixtures/app/src: pages/nullableSourceFixed.tsx, soundness/factories.ts.)

type Paging = { limit: number };
const make = (paging: Paging) => ({ limit: paging.limit + 1 });

function pick(fallback: Todo, choose: (todo: Todo) => Todo) {
  return choose(fallback);
}

// TACTIQL1001, a list at module level, in another module or in a class field: "Make the list in the function that
// reads it (const list: Todo[] = [], filled with list.push(todo))".
export function LocalList() {
  const list: Todo[] = [];
  for (const todo of startQuery().todos({ limit: 2 })) list.push(todo);
  return list.map((todo) => todo.text);
}

// TACTIQL1001, a container handed on: "Fill it where it is read", in the form of its kind.
export function FilledMap() {
  const m = new Map<string, Todo>();
  for (const todo of startQuery().todos({ limit: 2 })) m.set(todo.id, todo);
  return [...m.values()].map((todo) => todo.text);
}

export function FilledSet() {
  const s = new Set<Todo>();
  for (const todo of startQuery().todos({ limit: 2 })) s.add(todo);
  return [...s].map((todo) => todo.text);
}

export function FilledRecord() {
  const rec: Record<string, Todo> = {};
  for (const todo of startQuery().todos({ limit: 2 })) rec[todo.id] = todo;
  return Object.values(rec).map((todo) => todo.text);
}

export function FilledRecordOfLists() {
  const rec: Record<string, Todo[]> = {};
  for (const todo of startQuery().todos({ limit: 3 })) (rec[String(todo.done)] ??= []).push(todo);
  return Object.values(rec).map((list) => list.map((todo) => todo.text));
}

// TACTIQL1001, a list filled in a step not followed: "or group with Map.groupBy(todos, (todo) => key)", "Object.groupBy(...)".
export function GroupedMap() {
  const todos = startQuery().todos({ limit: 3 });
  return [...Map.groupBy(todos, (todo) => todo.done).values()].map((list) => list.map((todo) => todo.text));
}

export function GroupedRecord() {
  const todos = startQuery().todos({ limit: 3 });
  return Object.values(Object.groupBy(todos, (todo) => String(todo.done))).map((list) => list!.map((todo) => todo.text));
}

// TACTIQL1003, arguments a call returns: "Keep the result in a const before startQuery() (const args = make(paging);) and
// pass it: q.todos(args)", and under a condition "(const args = paging ? make(paging) : undefined;) ... args ? q.todos(args) : ...".
export function ArgsInConst(paging: Paging) {
  const args = make(paging);
  const q = startQuery();
  return q.todos(args).map((todo) => todo.text);
}

export function ArgsInConstGuarded(paging?: Paging) {
  const args = paging ? make(paging) : undefined;
  const q = startQuery();
  return args ? q.todos(args).map((todo) => todo.text) : 'none';
}

// TACTIQL1004, an argument that calls a function: "Compute the value before startQuery() (const limitValue =
// make(paging).limit;) and pass limitValue instead".
export function ValueInConst(paging: Paging) {
  const limitValue = make(paging).limit;
  const q = startQuery();
  return q.todos({ limit: limitValue }).map((todo) => todo.text);
}

// TACTIQL1001, a function whose code is out of sight returns the data: "Pass a function written inline, or one declared in this module".
export function InlineFunction() {
  const q = startQuery();
  return pick(q.todo({ id: '1' })!, (todo) => todo).text;
}
