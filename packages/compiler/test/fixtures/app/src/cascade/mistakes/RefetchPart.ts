import { startQuery, refetch } from '../../graphql';
export function RefetchPart() {
  const t = startQuery().todo({ id: 'x' })!;
  return () => refetch(t); // mistake
}
