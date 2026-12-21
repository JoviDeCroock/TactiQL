import { startQuery } from '../graphql';

// A function handed to a function of the project at a parameter that returns one of its type parameters (`make: () =>
// T`): what the body reads of what the function returns is selected, as for data handed at `x: T`.
function madeByKey<T>(make: () => T, key: keyof T) {
  return String(make()[key]);
}

export function MadeByKey() {
  const todo = startQuery().todos({ limit: 111 })[0]!;
  return <p>{madeByKey(() => todo, 'text')}</p>;
}
