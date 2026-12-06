import { startQuery, type Todo } from './graphql';

// `undefined` takes the default before the guard is tested; `null` does not.
function Shown({ todo, show = true }: { todo: Todo; show?: boolean | null }) {
  return show && todo.text;
}

// Passes `show` on without a default of its own: the child's applies.
function Forward({ todo, show }: { todo: Todo; show?: boolean | null }) {
  return <Shown todo={todo} show={show} />;
}

export function GuardDefault(props: { show?: boolean | null }) {
  const todo = startQuery().todo({ id: '1' });
  return todo && <Shown todo={todo} show={props.show} />;
}

export function GuardForward(props: { show?: boolean | null }) {
  const todo = startQuery().todo({ id: '1' });
  return todo && <Forward todo={todo} show={props.show} />;
}

function Paged({ todo, first = 3 }: { todo: Todo; first?: number }) {
  return todo.comments({ first }).length;
}

function ForwardPaged({ todo, first }: { todo: Todo; first?: number }) {
  return <Paged todo={todo} first={first} />;
}

function Avatar({ todo, size = 32 }: { todo: Todo; size?: number }) {
  return todo.author?.avatar({ size });
}

function ForwardAvatar({ todo, size }: { todo: Todo; size?: number }) {
  return <Avatar todo={todo} size={size} />;
}

export function ValueDefault(props: { first?: number; size?: number }) {
  const todo = startQuery().todo({ id: '1' });
  return todo && [<ForwardPaged todo={todo} first={props.first} />, <ForwardAvatar todo={todo} size={props.size} />];
}

// The default of the whole parameter, and of a destructured prop read through an alias.
function Enclosing(todo: Todo, options = { show: true }) {
  return options.show && todo.text;
}

function Aliased({ todo, show = true }: { todo: Todo; show?: boolean }) {
  const visible = show;
  return visible && todo.done;
}

function Nested(todo: Todo, { deep: { show = true } = {} }: { deep?: { show?: boolean } } = {}) {
  return show && todo.id;
}

export function EnclosingDefault(props: { options?: { show: boolean } }) {
  const todo = startQuery().todo({ id: '1' });
  return todo && [Enclosing(todo), <Aliased todo={todo} />, Nested(todo, {}), Enclosing(todo, props.options)];
}

// The same fragment directly and through a component passing its prop on.
export function GuardBoth(props: { show?: boolean | null }) {
  const todo = startQuery().todo({ id: '1' });
  return todo && [<Shown todo={todo} show={props.show} />, <Forward todo={todo} show={props.show} />];
}
