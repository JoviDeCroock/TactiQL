import type { Todo } from '../graphql';

// A module's own `Promise` (QA13 #17): not the global.
export const Promise = {
  all(_pending: readonly PromiseLike<Todo>[]) {
    return { author: 'imported author' };
  },
};
