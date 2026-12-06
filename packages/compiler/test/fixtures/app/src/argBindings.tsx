import { startQuery, type Todo } from './graphql';

// A key with a dot in it is not a property path.
function Dotted({ todo, 'a.b': x, a }: { todo: Todo; 'a.b'?: boolean; a?: { b?: boolean } }) {
  return [x && todo.text, a?.b && todo.done];
}

export function DottedKeys() {
  const todo = startQuery().todo({ id: '1' });
  return todo && Dotted({ todo, 'a.b': true, a: { b: false } });
}

// Reads its guards in one order; the test reverses it.
function Ordered({ todo, a, b }: { todo: Todo; a?: boolean; b?: boolean }) {
  return [a && todo.text, b && todo.done];
}

export function ReadOrder() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <Ordered todo={todo} a b />;
}

function Page({ todo, n }: { todo: Todo; n?: number }) {
  return todo.comments({ first: n }).length;
}

// The argument values of these two specializations hash alike in their first 8 characters.
export function HashClash() {
  const query = startQuery();
  const one = query.todo({ id: '1' });
  const two = query.todo({ id: '2' });
  return [one && <Page todo={one} n={39145} />, two && <Page todo={two} n={61908} />];
}

function Flag({ todo, on }: { todo: Todo; on?: boolean }) {
  return on && todo.text;
}

// Computed keys override what comes before them, as in JavaScript.
export function ComputedKeys(props: { key: string; which: 'n' | 'm' }) {
  const query = startQuery();
  const one = query.todo({ id: '1' });
  const two = query.todo({ id: '2' });
  const three = query.todo({ id: '3' });
  return [
    one && Page({ todo: one, n: 1, ['n']: 2 }),
    two && Page({ todo: two, [props.key]: 2, n: 3 }),
    three && [Flag({ todo: three, on: false, [props.key]: true }), Flag({ todo: three, on: false, [props.which]: true })],
  ];
}

// Values that change after the query starts: the guards widen.
function Aliasing(todo: Todo, options: { show: boolean }) {
  const alias = options;
  alias.show = true;
  return options.show && todo.done;
}

export function Reassigned() {
  let show = Boolean(0);
  const todo = startQuery().todo({ id: '1' });
  show = !show;
  return todo && [<Flag todo={todo} on={show} />, Aliasing(todo, { show: false })];
}

function Sized({ todo, size }: { todo: Todo; size: number }) {
  return todo.author?.avatar({ size });
}

// Bindings are read where the query starts, before `props &&` has run.
export function Optional(props?: { show: boolean; size: number }) {
  const todo = startQuery().todo({ id: '1' });
  return props && todo && [<Flag todo={todo} on={props.show} />, <Sized todo={todo} size={props.size} />];
}

// One fragment reaches one object through two wrappers with different guards.
function On({ todo }: { todo: Todo }) {
  return <Flag todo={todo} on={true} />;
}

function Off({ todo }: { todo: Todo }) {
  return <Flag todo={todo} on={false} />;
}

export function GuardWrappers() {
  const todo = startQuery().todo({ id: '1' });
  return todo && [<On todo={todo} />, <Off todo={todo} />];
}
