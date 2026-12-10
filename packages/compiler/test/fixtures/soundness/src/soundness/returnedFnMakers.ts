import type { Todo } from '../graphql';

// The factories returnedFns.ts calls from another module.
export function facMakeText() {
  return (todo: Todo) => todo.text;
}
export const facMakeDone = () => (todo: Todo) => String(todo.done);
export function facBy(key: 'text' | 'id') {
  return (todo: Todo) => todo[key];
}
export function facColumns() {
  return { title: (t: Todo) => t.text, done: (t: Todo) => String(t.done) };
}
const facList = [(t: Todo) => t.id, (t: Todo) => t.text];
export function facListOf() {
  return facList;
}
export function facIdentity<T>(x: T): T {
  return x;
}
export class FacFactory {
  render() {
    return (todo: Todo) => todo.text;
  }
}
export const facByKey = <K extends keyof Todo>(key: K) => (a: Todo, b: Todo) => String(a[key]).localeCompare(String(b[key]));
export function facPick(done: boolean) {
  return done ? (t: Todo) => String(t.done) : (t: Todo) => t.text;
}
export const facNested = (prefix: string) => (suffix: string) => (t: Todo) => prefix + t.text + suffix;
