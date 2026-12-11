// A ring across two modules whose only write is in this one: found from either entry, whichever module is
// transformed first (QA12, which passed: kept as a test). See crossModuleRingPeer.ts.
import { startQuery } from '../graphql';
import { peer } from './crossModuleRingPeer';

export type Box = { n: number };

export function head(box: Box, depth: number) {
  box.n++;
  if (depth > 0) peer(box, depth - 1);
}

export function FromHead(box: Box) {
  const query = startQuery();
  head(box, 1);
  return query.todos({ limit: box.n }).length;
}
