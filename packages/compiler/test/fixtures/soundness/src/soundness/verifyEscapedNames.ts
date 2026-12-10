import { startQuery } from '../graphql';

// The same names spelled with Unicode escapes: identifiers are what they decode to.
const $nogqlVerify = 40;
const $nogqlRec\u{65}iver = 1;

export function Escaped(n = 1) {
  return startQuery().todo({ id: '1' })!.comments({ first: n }).length + $nogqlVerify + $nogqlRec\u{65}iver;
}
