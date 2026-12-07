import { startQuery, type Todo, type User } from '../graphql';

// Field arguments computed from props: each spread computes the value from what it passes.
function Doubled({ user, n }: { user: User; n: number }) {
  return <i>{user.avatar({ size: n * 2 })}</i>;
}
function Chosen({ todo, big = false }: { todo: Todo; big?: boolean }) {
  return <i>{todo.comments({ first: big ? 10 : 2 }).length}</i>;
}
function Labelled({ todo, prefix, count }: { todo: Todo; prefix: string; count?: number }) {
  return <i>{todo.note({ locale: `${prefix}-${count ?? 1}` })}</i>;
}
// Two levels: the wrapper passes on a value computed from its own prop.
function Wrapper({ user, count }: { user: User; count: number }) {
  return <Doubled user={user} n={count + 1} />;
}
// A hook that takes the data.
function useAvatar(user: User, scale: number) {
  return user.avatar({ size: scale * 16 });
}
function Hooked({ todo, scale }: { todo: Todo; scale: number }) {
  return <i>{todo.author && useAvatar(todo.author, scale)}</i>;
}

// Literals fold where the fragment is spread.
export function Literals() {
  return startQuery().todos({ limit: 2 }).map((todo) => (
    <div key={todo.id}>
      <Chosen todo={todo} big />
      <Labelled todo={todo} prefix="en" />
      {todo.author && <Doubled user={todo.author} n={3} />}
    </div>
  ));
}

// A value of the component that starts the query: a variable computed where it starts.
export function Levels({ k }: { k: number }) {
  const viewer = startQuery().viewer;
  return viewer && <Wrapper user={viewer} count={k} />;
}

export function Hook({ k }: { k: number }) {
  return startQuery().todos({ limit: 1 }).map((todo) => <Hooked key={todo.id} todo={todo} scale={k} />);
}
