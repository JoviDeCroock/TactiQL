import type { Todo } from '../graphql';

// A list of another module, for the recipes of TACTIQL1055 (recipes.test.ts).
export const columns = [
  { title: 'Text', cell: (todo: Todo) => todo.text as unknown },
  { title: 'Done', cell: (todo: Todo) => todo.done as unknown },
];
