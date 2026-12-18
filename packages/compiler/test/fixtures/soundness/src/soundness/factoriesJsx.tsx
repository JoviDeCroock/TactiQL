import { startQuery } from '../graphql';

function Run<T>(p: { fallback: T; make: () => T; render: (value: T) => React.JSX.Element }) {
  return p.render(p.make());
}

// A callback's parameter may get what a function passed alongside returns.
export function PropFactory() {
  const q = startQuery();
  return <Run fallback={q.todo({ id: '1' })!} make={() => q.todo({ id: '2' })!} render={(todo) => <b>{todo.text}</b>} />;
}
