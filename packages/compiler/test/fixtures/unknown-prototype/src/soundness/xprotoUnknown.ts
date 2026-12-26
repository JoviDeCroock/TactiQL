import type { Todo } from '../graphql';

class XUnknown {
  readonly kind = 'Unknown' as const;
  render(todo: Todo): unknown {
    return todo.text;
  }
}
// A prototype set from another module to one the compiler cannot tell (what a function out of sight returns).
declare function loadPrototype(): object;
export const xUnknown = new XUnknown();
export function install() {
  Object.setPrototypeOf(xUnknown, loadPrototype());
}
