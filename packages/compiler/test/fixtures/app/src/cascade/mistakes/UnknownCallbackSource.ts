import { type Todo } from '../../graphql';
declare function getRows(): readonly Todo[];
export function UnknownCallbackSource() {
  const rows = getRows(); // mistake
  return rows.map((t) => [t.id, t.text]);
}
