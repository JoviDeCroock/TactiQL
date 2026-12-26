import { startQuery } from '../../graphql';
export function NullableMethodPlain() {
  return startQuery().todo({ id: 'todo' })?.note; // mistake
}
