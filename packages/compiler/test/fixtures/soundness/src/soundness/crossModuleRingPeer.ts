// The other half of crossModuleRingHead.ts's ring.
import { startQuery } from '../graphql';
import { head, type Box } from './crossModuleRingHead';

export function peer(box: Box, depth: number) {
  head(box, depth);
}

export function FromPeer(box: Box) {
  const query = startQuery();
  peer(box, 1);
  return query.todos({ limit: box.n }).length;
}
