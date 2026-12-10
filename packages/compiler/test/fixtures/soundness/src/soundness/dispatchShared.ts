import type { Todo } from '../graphql';

// A member only this module declares: two modules call it on the same type (dispatchSharedQuery.ts, dispatchSharedFragment.ts).
export class Painter {
  paintOnce(todo: Todo): unknown {
    return todo.text;
  }
}
