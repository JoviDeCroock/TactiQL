import { startQuery } from '../graphql';
import type { Painter } from './dispatchShared';

// Runs `paintOnce` of every implementation of Painter in the project.
export function PaintFirst(painter: Painter) {
  return painter.paintOnce(startQuery().todos({ limit: 1 })[0]!);
}
