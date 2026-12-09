import type { Todo } from '../graphql';

export const keptText = (todo: Todo) => todo.text;
export const keptDone = (todo: Todo) => String(todo.done);
export const keptAuthor = (todo: Todo) => todo.author?.name ?? 'nobody';
// A singleton another module reads.
export const keptSingleton = { show: keptText, other: keptDone };
// One a third module fills in (`keptFnFiller.ts`).
export const keptFilled: { show: (todo: Todo) => string } = { show: keptText };
