import type { Todo } from '../graphql';

// A class a call dispatches on by type (dispatchCaller.ts); dispatchPlain.ts extends it without an override.
export class DispatchBase {
  render(todo: Todo): unknown {
    return todo.text;
  }
}
