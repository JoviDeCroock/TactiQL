import { startQuery } from '../graphql';
import { deep0, deep12 } from './genericDepth';

// genericDepth.ts's chain, the shallow call made first: the same fields, the same diagnostic.

export function ShallowFirst() {
  return [deep12(startQuery().todos({ limit: 2 }), 'text'), deep0(startQuery().todos({ limit: 3 }), 'done')];
}
