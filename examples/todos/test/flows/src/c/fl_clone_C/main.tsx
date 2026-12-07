import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
function copy<T>(x: T): T { return structuredClone(x); }
function C() { const q = startQuery(); const c = structuredClone(wrap(q.todo({ id: 't1' })!)); const { todo: { author, ...rest } } = c; return <i>{author.joined}{rest.createdAt}</i>; }

export function App() { return <C />; }
