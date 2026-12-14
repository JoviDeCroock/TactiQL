export const Hidden = (todo: any) => todo.text;
// Line 1's `any` is a TACTIQL1160 (schema data is handed to it), at the offset where untypedForeignShared.ts declares
// `sharedTodoText: any`. `why` on line 10 says nothing of it: that value is another module's, not this one's.
import { startQuery } from '../graphql';
import { sharedTodoText } from './untypedForeignShared';

export function Reader() {
  const todo = startQuery().todo({ id: '1' })!;
  const label = Hidden(todo);
  const other = sharedTodoText.text;
  return `${label} ${other}`;
}
