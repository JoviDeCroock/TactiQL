import { startQuery } from '../graphql';
import { pluckShared, pluckTwice } from './genericHelpersShared';

// A generic helper of another module: what its body reads of each item is selected here, for the key given here.
export function ImportedPluck() {
  return pluckShared(startQuery().todos({ limit: 2 }), 'done');
}
export function ImportedTwice() {
  return pluckTwice(startQuery().todos({ limit: 2 }), 'text');
}
