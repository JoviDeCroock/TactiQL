import { startQuery } from '../graphql';

// A tag typed any handed schema data: TACTIQL1160, as a call of a callee typed any (QA13 #8: was silent).
export function AnyTag(opaque: any) {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, opaque`${todo}`];
}

declare const untyped: any;

export function DeclaredAnyTag() {
  const todo = startQuery().todo({ id: '1' })!;
  return untyped`label ${todo}`;
}
