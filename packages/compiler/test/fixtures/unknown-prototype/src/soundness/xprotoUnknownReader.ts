import { startQuery } from '../graphql';
import { xUnknown } from './xprotoUnknown';

// TACTIQL1055 naming the write in xprotoUnknown.ts; what to write instead: xprotoUnknownAdvice.ts.
export function Unknown() {
  return xUnknown.render(startQuery().todos({ limit: 1 })[0]!);
}
