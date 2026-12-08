/**
 * The bench's generated app: `features` features of five modules each (a page with a query
 * and a mutation, a list item and an author component with fragments, a module of hooks,
 * and plain utility code that never touches the schema), with the compiler fixture's
 * schema and tsconfig. Shared by the bench, its profile and the scaling test.
 */
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const fixture = join(dirname(fileURLToPath(import.meta.url)), '..', 'test', 'fixtures', 'app');

export function generate(root: string, features: number): void {
  mkdirSync(join(root, 'src'), { recursive: true });
  copyFileSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
  copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
  for (const name of ['react.d.ts', 'jsx.d.ts', 'runtime.d.ts']) copyFileSync(join(fixture, 'src', name), join(root, 'src', name));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, 'src', path)), { recursive: true });
    writeFileSync(join(root, 'src', path), text);
  };
  for (let i = 0; i < features; i++) {
    write(`f${i}/Author${i}.tsx`, `import type { User } from '../graphql';
export function Author${i}({ user, large }: { user: User; large?: boolean }) {
  return <span title={user.id}>{user.name}{large && user.avatar({ size: 64 })}</span>;
}
`);
    write(`f${i}/Item${i}.tsx`, `import type { Todo } from '../graphql';
import { Author${i} } from './Author${i}';
import { format${i} } from './util${i}';
export function Item${i}({ todo, details }: { todo: Todo; details: boolean }) {
  const { text, done } = todo;
  return (
    <li>
      {done ? 'x' : ' '} {format${i}(text)}
      {todo.author && <Author${i} user={todo.author} large={details} />}
      {details && todo.comments({ first: 3 }).map((comment) => <p key={comment.id}>{comment.body} by {comment.author.name}</p>)}
    </li>
  );
}
`);
    write(`f${i}/use${i}.ts`, `import { startQuery } from '../graphql';
export function useTodo${i}(id: string) {
  const query = startQuery();
  return query.todo({ id });
}
export function useViewer${i}() {
  return startQuery().viewer;
}
`);
    write(`f${i}/Page${i}.tsx`, `import { startQuery, startMutation } from '../graphql';
import { Item${i} } from './Item${i}';
import { useTodo${i}, useViewer${i} } from './use${i}';
import { clamp${i} } from './util${i}';
export function Page${i}(props: { limit: number; details: boolean; id: string }) {
  const limit = clamp${i}(props.limit);
  const query = startQuery();
  const todos = query.todos({ limit, status: 'OPEN' });
  const viewer = useViewer${i}();
  const single = useTodo${i}(props.id);
  const mutation = startMutation();
  const add = async () => {
    const todo = await mutation.addTodo({ text: 'new' });
    console.log(todo.id, todo.text);
  };
  return (
    <section>
      <h1 onClick={add}>{viewer?.name}</h1>
      {single && <Item${i} todo={single} details />}
      <ul>{todos.map((todo) => <Item${i} key={todo.id} todo={todo} details={props.details} />)}</ul>
    </section>
  );
}
`);
    const helpers = Array.from({ length: 20 }, (_, k) => `export function helper${i}_${k}(values: readonly number[], factor = ${k}): number[] {
  const out: number[] = [];
  for (const value of values) out.push(value * factor + ${k});
  return out.filter((v) => v % 2 === 0).map((v) => Math.round(v / 3));
}`);
    write(`f${i}/util${i}.ts`, `export const format${i} = (text: string) => text.trim().slice(0, 80);
export const clamp${i} = (n: number) => Math.max(1, Math.min(100, n));
${helpers.join('\n')}
`);
  }
}
