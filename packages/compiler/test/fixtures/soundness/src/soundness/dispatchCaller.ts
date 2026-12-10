import { startQuery } from '../graphql';
import type { DispatchBase } from './dispatchBase';

// Runs `render` of every class of the project a DispatchBase may be, whatever module declares it.
export function DispatchCaller(renderer: DispatchBase) {
  return renderer.render(startQuery().todos({ limit: 1 })[0]!);
}
