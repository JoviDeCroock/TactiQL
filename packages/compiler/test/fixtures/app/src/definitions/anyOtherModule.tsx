import { startQuery } from '../graphql';
import { describeAny, describeNarrowed, describeUnknown } from './anyHelpers';

// A function of another module typed any where it gets schema data (TACTIQL1160 here, the
// annotation related), or typed unknown and cast back there (TACTIQL1215 there).
export function OtherModule() {
  const todo = startQuery().todo({ id: '7' })!;
  return [describeAny(todo), describeUnknown(todo), describeNarrowed(todo)];
}
