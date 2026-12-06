import { startQuery, type Todo } from '../graphql';

function Card({ todo, first }: { todo: Todo; first: number }) {
  return todo.comments({ first }).map((comment) => comment.body);
}

function Carousel<T>({ items, renderItem }: { items: readonly T[]; renderItem: (item: T) => unknown }) {
  return items.map((item) => renderItem(item));
}

// Query data is not known when the query starts.
export function FromData() {
  const todos = startQuery().todos({});
  return <Carousel items={todos} renderItem={(todo) => <Card todo={todo} first={todo.text.length} />} />;
}

// A value computed in the callback is not either.
export function Computed({ first }: { first: number }) {
  const todos = startQuery().todos({});
  return (
    <Carousel
      items={todos}
      renderItem={(todo) => {
        const n = first + todos.length;
        return <Card todo={todo} first={n} />;
      }}
    />
  );
}
