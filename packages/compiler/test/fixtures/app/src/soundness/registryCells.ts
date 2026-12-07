import type { Todo } from '../graphql';

// A list and an object of functions another module calls with data (see registries.ts).
export const sharedColumns: { title: string; cell: (todo: Todo) => unknown }[] = [
  { title: 'Done', cell: (todo) => todo.done },
  { title: 'Author', cell: (todo) => todo.author?.name },
];

export const sharedCells = {
  text: (todo: Todo) => todo.text,
  author: (todo: Todo) => todo.author?.id,
};
