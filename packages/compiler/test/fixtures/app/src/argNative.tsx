import { startQuery, type Todo, type User } from './graphql';

// Values that reach one object through spreads of different fragments: GraphQL cannot
// compare the variables of two fragments, so the native document specializes there.

function Child({ todo, first = 2 }: { todo: Todo; first?: number }) {
  return todo.comments({ first }).length;
}

function Wrapper({ todo, first }: { todo: Todo; first?: number }) {
  return <Child todo={todo} first={first} />;
}

// One value reaches Child directly and through Wrapper.
export function Twice(props: { n: number }) {
  const todo = startQuery().todo({ id: '1' });
  return todo && [<Child todo={todo} first={props.n} />, <Wrapper todo={todo} first={props.n} />];
}

function Bodies({ todo, first = 2 }: { todo: Todo; first?: number }) {
  return todo.comments({ first }).map((comment) => comment.body);
}

// Two components read one field with the value each is passed.
export function SameField(props: { n: number }) {
  const todo = startQuery().todo({ id: '1' });
  return todo && [<Child todo={todo} first={props.n} />, <Bodies todo={todo} first={props.n} />];
}

function Fixed({ todo }: { todo: Todo }) {
  return <Child todo={todo} first={3} />;
}

// A component without arguments passes a constant on, which the query passes too.
export function Constant() {
  const todo = startQuery().todo({ id: '1' });
  return todo && [<Child todo={todo} first={3} />, <Fixed todo={todo} />];
}

function AuthorAvatar({ user, size = 32 }: { user: User; size?: number }) {
  return user.avatar({ size });
}

function TodoAvatar({ todo, size }: { todo: Todo; size?: number }) {
  return todo.author && <AuthorAvatar user={todo.author} size={size} />;
}

// The meeting is one level down; spreads that meet nothing keep their arguments.
export function Nested(props: { size: number; n: number }) {
  const todo = startQuery().todo({ id: '1' });
  return todo && [
    <TodoAvatar todo={todo} size={props.size} />,
    todo.author && <AuthorAvatar user={todo.author} size={props.size} />,
    <Bodies todo={todo} first={props.n} />,
  ];
}

function Both({ todo, first }: { todo: Todo; first?: number }) {
  return [<Child todo={todo} first={first} />, <Wrapper todo={todo} first={first} />];
}

// The values meet inside a component the query spreads, with a guard next to them.
export function Inside(props: { n: number; show: boolean }) {
  const todo = startQuery().todo({ id: '1' });
  return todo && [<Both todo={todo} first={props.n} />, props.show && todo.text];
}
