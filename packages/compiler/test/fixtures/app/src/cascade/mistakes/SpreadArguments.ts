import { startQuery } from '../../graphql';
export function SpreadArguments(params: Record<string, number>) {
  return startQuery().todos({ ...params })[0]?.text; // mistake
}
