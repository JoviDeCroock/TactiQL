import { pluck } from 'ramda';
import { startQuery } from '../graphql';

// A key of a type parameter constrained to an item of the data's (`K extends keyof U`, `U extends C[number]`) names a field.
export function Pluck() {
  return pluck('text', startQuery().todos({ limit: 2 })).join();
}
