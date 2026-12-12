import { startQuery } from '../graphql';

// The same names spelled with Unicode escapes: identifiers are what they decode to.
const $tactiqlVerify = 40;
const $tactiqlRec\u{65}iver = 1;

export function Escaped(n = 1) {
  return startQuery().todo({ id: '1' })!.comments({ first: n }).length + $tactiqlVerify + $tactiqlRec\u{65}iver;
}
