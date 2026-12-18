import { startQuery, type Item, type Todo, type User } from './graphql';

function Row({ todo }: { todo: Todo }) {
  const { title } = todo;
  return (
    <li>
      {todo.title} {title} {todo.label} {todo.text} {todo.done ? 'done' : ''}
      <img src={todo.avatar({ px: 24 })} />
      <img src={todo.avatar({ size: 24 })} />
    </li>
  );
}

function Kept({ todo }: { todo: Todo }) {
  // tactiql-ignore TACTIQL1372
  return <i>{todo.title}</i>;
}

function Label({ item }: { item: Item }) {
  return <span>{item.label}</span>;
}

// With keys: { User: ['login'] }, every User is fetched with its login: a field nothing here reads.
function Name({ user }: { user: User }) {
  return <b>{user.name}</b>;
}

export function Page() {
  const query = startQuery();
  return (
    <ul>
      {query.todos.map((todo) => <Row key={todo.id} todo={todo} />)}
      {query.todos.map((todo) => <Kept key={todo.id} todo={todo} />)}
      {query.items.map((item) => <Label key={item.id} item={item} />)}
      <Name user={query.viewer} />
    </ul>
  );
}
