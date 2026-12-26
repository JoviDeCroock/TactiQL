import { type Todo } from '../../graphql';
declare function load(): Todo;
export function OpaqueCall() {
  const item = load(); // mistake
  return item.text + item.id;
}
