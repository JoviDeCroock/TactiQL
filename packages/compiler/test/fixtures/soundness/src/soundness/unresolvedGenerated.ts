// startQuery() imported from a module that does not resolve (a misspelt path, an alias tsconfig.json
// does not map): not the generated entry, so no query would be compiled from this module (TACTIQL1353).
// @ts-expect-error: a misspelt path, on purpose
import { startQuery } from '../graphqll';
// A type alone from the same place says nothing: no query starts from it.
// @ts-expect-error: a misspelt path, on purpose
import type { Todo } from '../graphqll';

export function Texts() {
  return startQuery().todos({ limit: 3 }).map((todo: Todo) => todo.text);
}
