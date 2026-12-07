import { startQuery, type Todo } from '../graphql';
import { locale } from './session';

function Carousel<T>({ items, renderItem }: { items: readonly T[]; renderItem: (item: T) => unknown }) {
  return items.map((item) => renderItem(item));
}

// A prop and an ambient value side by side: the prop comes from the owner, the locale from where the query starts.
function Card({ todo, first }: { todo: Todo; first: number }) {
  return (
    <div>
      {todo.note({ locale: locale.value })}
      {todo.comments({ first }).length}
    </div>
  );
}

// The render callback forwards nothing it does not have to.
export function Shop({ first }: { first: number }) {
  const todos = startQuery().todos({});
  return <Carousel items={todos} renderItem={(todo) => <Card todo={todo} first={first} />} />;
}
