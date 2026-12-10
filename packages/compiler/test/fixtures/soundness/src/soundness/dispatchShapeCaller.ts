import { startQuery } from '../graphql';
import type { ShapePainter } from './dispatchShape';

// Runs `paintShape` of every class of the project whose instances are ShapePainters (by their members), whatever module declares it.
export function DispatchShapeCaller(painter: ShapePainter) {
  return painter.paintShape(startQuery().todos({ limit: 1 })[0]!);
}
