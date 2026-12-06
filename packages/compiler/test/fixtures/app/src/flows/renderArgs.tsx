import { startQuery, type Todo } from '../graphql';

function Card({ todo, first, size = 10 }: { todo: Todo; first: number; size?: number }) {
  return [todo.comments({ first }).map((comment) => comment.body), todo.author?.avatar({ size })];
}

function Carousel<T>({ items, perPage = 4, renderItem, keyOf }: { items: readonly T[]; perPage?: number; renderItem: (item: T) => unknown; keyOf: (item: T) => string }) {
  const [start] = useState(0);
  const visible = items.slice(start, start + perPage);
  return visible.map((item) => <li key={keyOf(item)}>{renderItem(item)}</li>);
}

export function Home({ first }: { first: number }) {
  const page = startQuery().todoPages({ first: 10 });
  return (
    <div>
      {page.edges.map((edge) => <Card todo={edge.node} first={first} size={20} />)}
      <Carousel items={page.edges} keyOf={(edge) => edge.cursor} renderItem={(edge) => <Card todo={edge.node} first={first} size={20} />} />
    </div>
  );
}

export function Named({ first }: { first: number }) {
  const todos = startQuery().todos({});
  const render = (todo: Todo) => <Card todo={todo} first={first} />;
  return todos.map(render);
}

declare function useSession(): { first: { value: number } };

export function Session() {
  const session = useSession();
  const first = session.first.value;
  const page = startQuery().todoPages({ first: 10 });
  return <Carousel items={page.edges} keyOf={(edge) => edge.cursor} renderItem={(edge) => <Card todo={edge.node} first={first} />} />;
}
