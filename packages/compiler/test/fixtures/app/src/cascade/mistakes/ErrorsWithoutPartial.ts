import { startQuery, errorsOf } from '../../graphql';
export function ErrorsWithoutPartial() {
  const q = startQuery();
  return [q.viewer?.name, errorsOf(q)]; // mistake
}
