import type { Todo } from '../graphql';

// A Map whose functions are written in it (QA pass 8, #21): each owns a fragment named after the Map and its key.
export const qaInlineFns = new Map([
  ['text', (todo: Todo) => todo.text],
  ['done', (todo: Todo) => String(todo.done)],
]);
