import { sortBy } from 'remeda';
import { startQuery } from '../graphql';

// A function written in a list handed to a library call is called with the data handed beside it.
export function Pair() {
  return sortBy(startQuery().todos({ limit: 2 }), [(todo) => todo.text, 'desc']).map((todo) => todo.id).join();
}

export function TwoPairs() {
  return sortBy(startQuery().todos({ limit: 2 }), [(todo) => todo.text, 'desc'], [(todo) => todo.done, 'asc']).map((todo) => todo.id).join();
}

// Its parameter typed any: TACTIQL1160.
export function TypedAny() {
  return sortBy(startQuery().todos({ limit: 2 }), [(todo: any) => todo.text, 'desc']).map((todo) => todo.id).join();
}
