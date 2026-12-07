import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
function boxes(todos: Todo[]) { return todos.flatMap((todo) => [{ todo }, { todo: todo }]); }
function C() { const q = startQuery(); const todos = q.todos({ limit: 2 });
  const list = todos.reduce((acc, todo) => [...acc, todo], [] as Todo[]);
  const obj = todos.reduce((acc, todo) => ({ ...acc, last: todo }), { last: todos[0]! });
  const authors = todos.reduce<User[]>((acc, t) => acc.concat(t.author), []);
  return <i>{list.map((t) => t.status)}{obj.last.createdAt}{authors.map((u) => u.email)}{q.todos.map((t) => t.text)}</i>; }

export function App() { return <C />; }
