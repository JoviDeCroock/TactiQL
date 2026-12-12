import type { Todo } from '../graphql';

// Registries another module (registryItemPlugin.ts) changes through an item, a loop, a callback, a copy
// or an object holding them: each read with data is TACTIQL1055 naming where.
export interface ItemColumn {
  title: string;
  cell: (todo: Todo) => unknown;
}
export const inLoop: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const inForEach: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const found: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const named: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const held: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const atAssigned: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const bracketPushed: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const destructured: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const objectDestructured: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const entriesLoop: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const filtered: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const mapped: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const someAssigned: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const reduced: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const sliced: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const spreadCopy: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const protoPushed: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const applyPushed: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const inList: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const helperPushed: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const helperSet: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const returned: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const commaPushed: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
export const boxed = { text: (todo: Todo): unknown => todo.text };
export const declaredHere: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
const doneHere = (todo: Todo): unknown => todo.done;
export function decorateHere() {
  for (const column of declaredHere) column.cell = doneHere;
}
