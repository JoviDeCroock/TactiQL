import { startQuery } from '../graphql';

// A tagged template's tag writes what a substitution holds (`bump\`${p}\``): the value read after the query starts
// would be stale, TACTIQL1004. Was (QA12 #1, its write side): `$n` hoisted silently.

type Box = { n: number };

const bump = (_strings: TemplateStringsArray, box: Box) => {
  box.n += 1;
  return '';
};

export function TagWrites(p: Box) {
  const q = startQuery();
  void bump`${p}`;
  return q.todos({ limit: p.n }).length;
}

// The tag a parameter of a helper holds, run by the helper with what it is given.
function apply(box: Box, tag: (strings: TemplateStringsArray, box: Box) => string) {
  return tag`${box}`;
}
export function HelperTag(p: Box) {
  const q = startQuery();
  apply(p, bump);
  return q.todos({ limit: p.n }).length;
}
