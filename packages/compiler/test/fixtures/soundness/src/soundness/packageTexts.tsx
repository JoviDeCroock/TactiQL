import { sortMatches, useDefaults } from 'form-defaults';
import { startQuery } from '../graphql';

// A function in a list of keys in an options object gets the rows beside it: what it reads is selected, nothing said.
// Was: TACTIQL1001 at the function's parameter, though what it read was selected.
export function Matches({ q }: { q: string }) {
  const todos = startQuery().todos();
  return <p>{sortMatches(todos, q, { keys: ['text', (todo) => todo.author?.name ?? ''] }).length}</p>;
}
// Said once: the package reads every field of the defaults (TACTIQL1352, hand it the fields). Was: also TACTIQL1016 for
// `author.avatar`, whose fix (call the field) the user cannot make there.
export function Defaults() {
  const todo = startQuery().todos()[0]!;
  const { register } = useDefaults({ defaultValues: todo });
  return <input {...register('text')} />;
}
