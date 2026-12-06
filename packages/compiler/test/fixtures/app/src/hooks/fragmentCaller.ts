import { readTodo, useFragmentTodo } from './fragmentHook';

export function Reader() {
  return readTodo(useFragmentTodo());
}
