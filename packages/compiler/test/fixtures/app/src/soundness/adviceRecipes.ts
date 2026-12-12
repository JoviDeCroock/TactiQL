import { startQuery, type Todo, type User } from '../graphql';

// The code the recipes of TACTIQL1011, 1005, 1040, 1055 and 1085 suggest (diagnostics.ts), written
// as they say, with plain functions for components: each compiles and runs with the development
// guard on (soundness.test.ts). TACTIQL1139's: adviceContext.tsx.

function avatar(user: User, size: number) {
  return user.avatar({ size });
}

function comments(todo: Todo, first: number) {
  return todo.comments({ first }).map((comment) => comment.body);
}

// TACTIQL1011 pass-prop: "Pass the prop where the component is rendered".
export function PassProp() {
  const user = startQuery().viewer;
  return user && avatar(user, 32);
}

// TACTIQL1011 literal-default: "Give the prop a literal default where it is destructured".
function sized(user: User, size = 32) {
  return user.avatar({ size });
}

export function LiteralDefault() {
  const user = startQuery().viewer;
  return user && sized(user);
}

// TACTIQL1005 take-as-prop: "Take the value as a prop".
export function TakeAsProp() {
  const todo = startQuery().todo({ id: '1' });
  return todo && comments(todo, 2);
}

// TACTIQL1005 literal-default: "Give the prop a literal default".
function firstComments(todo: Todo, first = 1) {
  return todo.comments({ first }).map((comment) => comment.body);
}

export function PropDefault() {
  const todo = startQuery().todo({ id: '1' });
  return todo && firstComments(todo);
}

// TACTIQL1005 compute-in-parent: "Compute the value in the parent, and pass the result as a prop".
export function ComputeInParent(sizes: { first: number }) {
  const first = Math.max(sizes.first, 1);
  const todo = startQuery().todo({ id: '1' });
  return todo && comments(todo, first);
}

// TACTIQL1005 unchanged-parameter: "Read the prop without changing it, and write the change in the argument".
function moreComments(todo: Todo, first: number) {
  return todo.comments({ first: first + 1 }).map((comment) => comment.body);
}

export function UnchangedParameter() {
  const todo = startQuery().todo({ id: '1' });
  return todo && moreComments(todo, 1);
}

// TACTIQL1005 move-into-hook: "Read the field in the hook, with the value as its parameter".
function useComments(first: number) {
  return startQuery().todo({ id: '1' })?.comments({ first });
}

export function MoveIntoHook(first: number) {
  return useComments(first)?.map((comment) => comment.body);
}

// TACTIQL1040: "Compute the value in the component that starts the query, and pass it to the
// component that reads it from there": many() passes 32 props on, and no more.
function flag(todo: Todo, on?: boolean) {
  return on && todo.text;
}

function many(todo: Todo, p: Record<string, boolean | number | undefined>) {
  return [
    flag(todo, p.f1 as boolean),
    flag(todo, p.f2 as boolean),
    flag(todo, p.f3 as boolean),
    flag(todo, p.f4 as boolean),
    flag(todo, p.f5 as boolean),
    flag(todo, p.f6 as boolean),
    flag(todo, p.f7 as boolean),
    flag(todo, p.f8 as boolean),
    flag(todo, p.f9 as boolean),
    flag(todo, p.f10 as boolean),
    flag(todo, p.f11 as boolean),
    flag(todo, p.f12 as boolean),
    flag(todo, p.f13 as boolean),
    flag(todo, p.f14 as boolean),
    flag(todo, p.f15 as boolean),
    flag(todo, p.f16 as boolean),
    flag(todo, p.f17 as boolean),
    flag(todo, p.f18 as boolean),
    flag(todo, p.f19 as boolean),
    flag(todo, p.f20 as boolean),
    flag(todo, p.f21 as boolean),
    flag(todo, p.f22 as boolean),
    flag(todo, p.f23 as boolean),
    flag(todo, p.f24 as boolean),
    flag(todo, p.f25 as boolean),
    flag(todo, p.f26 as boolean),
    flag(todo, p.f27 as boolean),
    flag(todo, p.f28 as boolean),
    flag(todo, p.f29 as boolean),
    flag(todo, p.f30 as boolean),
    flag(todo, p.f31 as boolean),
    flag(todo, p.f32 as boolean),
  ];
}

export function PassedFromStart(props: Record<string, boolean | number | undefined>) {
  const first = props.n as number;
  const todo = startQuery().todo({ id: '1' });
  return todo && [many(todo, props).filter(Boolean), comments(todo, first)];
}

// TACTIQL1055 pass-function-written: "Pass a function written here, which calls the one picked with what it needs".
function row(todo: Todo, onSelect: (todo: Todo) => unknown) {
  return onSelect(todo);
}

export function FunctionWritten(kind: string) {
  const handlers: Record<string, (id: string) => string> = { pick: (id) => `picked ${id}` };
  const todo = startQuery().todo({ id: '1' });
  return todo && row(todo, (picked) => handlers[kind]!(picked.id));
}

// TACTIQL1055 call-function-list and call-directly: "Call the function where its list or object is, by its key", "Call the function directly".
const cells = { text: (todo: Todo) => todo.text as unknown, done: (todo: Todo) => todo.done as unknown };

export function ByKey(key: keyof typeof cells) {
  const todo = startQuery().todo({ id: '1' });
  return todo && [cells[key](todo), cells.text(todo)];
}

// TACTIQL1055 write-holder-out: "Write every function where the list or object is declared, and make another one to add more".
const base = [{ cell: (todo: Todo) => todo.text as unknown }];
const columns = [...base, { cell: (todo: Todo) => todo.done as unknown }];

export function WrittenOut() {
  const todo = startQuery().todo({ id: '1' });
  return todo && columns.map((column) => column.cell(todo));
}

// TACTIQL1055 const-written-list: "Hold the functions in a const list written out, or pass one written here".
function table(todo: Todo, list: readonly { cell: (todo: Todo) => unknown }[]) {
  return list.map((column) => column.cell(todo));
}

export function ListWrittenHere() {
  const todo = startQuery().todo({ id: '1' });
  return todo && table(todo, [{ cell: (t) => t.text }]);
}

// TACTIQL1085 check-typename: "Check __typename to tell which of its types it is, and read the fields that type has".
export function ByTypename() {
  return startQuery().search({ text: 'a' }).map((result) => (result.__typename === 'Todo' ? result.text : result.name));
}

// TACTIQL1085 read-where-schema-has-it: "Read the field where the schema has it, through a field that leads to that type".
export function ThroughAuthor() {
  return startQuery().todo({ id: '1' })?.author?.name;
}
