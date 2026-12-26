import { startQuery } from '../../graphql';
const pageSize = (n: string) => Number(n) * 10;
export function CallArgument(n: string) {
  return startQuery().todos({ limit: pageSize(n) })[0]?.text; // mistake
}
