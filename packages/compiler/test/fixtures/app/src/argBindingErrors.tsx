import { startQuery, type Todo } from './graphql';

function Page({ todo, n }: { todo: Todo; n?: number }) {
  return todo.comments({ first: n }).length;
}

export function ComputedKey() {
  const todo = startQuery().todo({ id: '1' });
  return todo && Page({ todo, n: 1, ['n' + '']: 2 });
}

export function Reassigned() {
  let first = 1;
  const todo = startQuery().todo({ id: '1' });
  first = 2;
  return todo && <Page todo={todo} n={first} />;
}

function Mutating(todo: Todo, options: { first: number }) {
  const alias = options;
  alias.first = 10;
  return todo.comments({ first: options.first });
}

export function Mutated() {
  const todo = startQuery().todo({ id: '1' });
  return todo && Mutating(todo, { first: 1 });
}

function Sized({ todo, size }: { todo: Todo; size: number }) {
  return todo.author?.avatar({ size });
}

export function Unsure(props?: { size: number }) {
  const todo = startQuery().todo({ id: '1' });
  const ready = props !== undefined;
  return ready && todo && <Sized todo={todo} size={props!.size} />;
}

function One({ todo }: { todo: Todo }) {
  return <Page todo={todo} n={1} />;
}

function Two({ todo }: { todo: Todo }) {
  return <Page todo={todo} n={2} />;
}

export function Wrapped() {
  const todo = startQuery().todo({ id: '1' });
  return todo && [<One todo={todo} />, <Two todo={todo} />];
}

function Flag({ todo, on }: { todo: Todo; on?: boolean }) {
  return on && todo.text;
}

// Passes 33 props on: more than the query follows.
function Many(todo: Todo, p: Record<string, boolean | number | undefined>) {
  return [
    Flag({ todo, on: p.f1 as boolean }),
    Flag({ todo, on: p.f2 as boolean }),
    Flag({ todo, on: p.f3 as boolean }),
    Flag({ todo, on: p.f4 as boolean }),
    Flag({ todo, on: p.f5 as boolean }),
    Flag({ todo, on: p.f6 as boolean }),
    Flag({ todo, on: p.f7 as boolean }),
    Flag({ todo, on: p.f8 as boolean }),
    Flag({ todo, on: p.f9 as boolean }),
    Flag({ todo, on: p.f10 as boolean }),
    Flag({ todo, on: p.f11 as boolean }),
    Flag({ todo, on: p.f12 as boolean }),
    Flag({ todo, on: p.f13 as boolean }),
    Flag({ todo, on: p.f14 as boolean }),
    Flag({ todo, on: p.f15 as boolean }),
    Flag({ todo, on: p.f16 as boolean }),
    Flag({ todo, on: p.f17 as boolean }),
    Flag({ todo, on: p.f18 as boolean }),
    Flag({ todo, on: p.f19 as boolean }),
    Flag({ todo, on: p.f20 as boolean }),
    Flag({ todo, on: p.f21 as boolean }),
    Flag({ todo, on: p.f22 as boolean }),
    Flag({ todo, on: p.f23 as boolean }),
    Flag({ todo, on: p.f24 as boolean }),
    Flag({ todo, on: p.f25 as boolean }),
    Flag({ todo, on: p.f26 as boolean }),
    Flag({ todo, on: p.f27 as boolean }),
    Flag({ todo, on: p.f28 as boolean }),
    Flag({ todo, on: p.f29 as boolean }),
    Flag({ todo, on: p.f30 as boolean }),
    Flag({ todo, on: p.f31 as boolean }),
    Flag({ todo, on: p.f32 as boolean }),
    Page({ todo, n: p.n as number }),
  ];
}

export function Overflow(props: Record<string, boolean | number | undefined>) {
  const todo = startQuery().todo({ id: '1' });
  return todo && Many(todo, props);
}
