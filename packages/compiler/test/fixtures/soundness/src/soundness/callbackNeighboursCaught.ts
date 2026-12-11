import { startQuery } from '../graphql';
import { libApply } from './hooks';

// Compiles; the development check throws at the read. A callback that writes its
// parameter, run with `p` by a library's helper, or by a helper a parameter holds (typed
// any here; any function a caller hands in is the development check's in the function
// itself, and followed at each caller). A guard such a write may change is widened.

type Box = { n: number };

export function LibraryHelper(p: Box) {
  const q = startQuery();
  libApply(p, (inner) => void (inner.n += 1));
  return q.todos({ limit: p.n }).length;
}

export function AnyHelper(p: Box, helper: any) {
  const q = startQuery();
  helper(p, (inner: Box) => void (inner.n += 1));
  return q.todos({ limit: p.n }).length;
}
