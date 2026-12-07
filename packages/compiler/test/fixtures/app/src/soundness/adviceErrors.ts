import { startQuery } from '../graphql';

// Arguments a call returns (review G7): the message says what to write (adviceFine.ts).

type Paging = { limit: number };
const make = (paging: Paging) => ({ limit: paging.limit + 1 });

export function ArgsFromCall(paging: Paging) {
  const q = startQuery();
  return q.todos(make(paging)).map((todo) => todo.text);
}

export function ArgsFromCallGuarded(paging?: Paging) {
  const q = startQuery();
  return paging ? q.todos(make(paging)).map((todo) => todo.text) : 'none';
}
