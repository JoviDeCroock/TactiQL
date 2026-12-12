// A function typed any handed schema data is TACTIQL1160, naming why: declared any, an entry of a Record of any, one
// branch of a conditional of functions that takes any (QA12, which passed: kept as a test).
import { startQuery, type Todo } from '../graphql';

declare const read: any;
declare const readers: Record<string, any>;

export function Declared() {
  const todo = startQuery().todo({ id: '1' })!;
  return read(todo);
}

export function Index(key: string) {
  const todo = startQuery().todo({ id: '1' })!;
  return readers[key](todo);
}

export function Mixed(choice: 0 | 1 | 2) {
  const todo = startQuery().todo({ id: '1' })!;
  const text = (value: Todo) => value.text;
  const done = (value: Todo) => value.done;
  const id = (value: any) => value.author.name;
  return (choice === 0 ? text : choice === 1 ? done : id)(todo);
}
