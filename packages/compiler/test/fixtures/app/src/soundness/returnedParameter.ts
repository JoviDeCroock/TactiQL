import { startQuery, type Todo } from '../graphql';
import { doneOnly, passOn, passOnOr } from './returnedParameterHelpers';

// A function of another module that returns its parameter runs what the call passes for it:
// each runs `doneOnly`, so `done` is selected.
type Cell = (todo: Todo) => unknown;

export function PassedOn() {
  const cell = passOn<Cell>(doneOnly);
  return cell(startQuery().todos({ limit: 1 })[0]!);
}

export function PassedOnOr() {
  const cell = passOnOr<Cell>(undefined, doneOnly);
  return cell(startQuery().todos({ limit: 2 })[0]!);
}
