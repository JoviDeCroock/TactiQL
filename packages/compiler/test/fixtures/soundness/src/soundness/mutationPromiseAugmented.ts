import { startMutation } from '../graphql';

// The global `Promise` with members the project adds: still the library's (QA13 #17).
declare global {
  interface Promise<T> {
    readonly label?: string;
  }
}

export function AugmentedAll(text: string) {
  const mutation = startMutation();
  // @ts-expect-error Promise.all gives a promise too.
  return Promise.all([mutation.addTodo({ text })]).author;
}
