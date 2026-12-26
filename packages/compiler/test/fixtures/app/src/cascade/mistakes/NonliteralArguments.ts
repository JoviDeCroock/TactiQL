import { startQuery } from '../../graphql';
export function NonliteralArguments(params: { limit: number; title: string }) {
  return startQuery().todos(params)[0]?.text; // mistake
}
