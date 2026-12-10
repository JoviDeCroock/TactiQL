import { startQuery } from '../graphql';
import { added, handed } from './xmapDefs';

// A Map another module adds to, or hands to a function: what it holds is not all written where it is declared.
export function Added(kind: string) {
  return added.get(kind)!(startQuery().todos({ limit: 1 })[0]!);
}
export function Handed(kind: string) {
  return handed.get(kind)!(startQuery().todos({ limit: 2 })[0]!);
}
