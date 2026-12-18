import { hashObject, keepObject, keepRecordAny, keepRecordUnknown, saveObject } from 'pass-through-package';
import { startQuery } from '../graphql';

// A package's function that gives back its argument's type (`T → T`) is taken as parametric: what the code reads of the
// result is selected; what the package reads of the data inside is not seen, and is not a diagnostic (as valtio's `proxy`
// in draftReads.tsx). A field the package enumerates that the code never reads is not fetched.
export function KeptObject() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return keepObject(todo).text;
}
export function KeptRecordAny() {
  const todo = startQuery().todos({ limit: 2 })[0]!;
  return keepRecordAny(todo).text;
}
// Changed when the generated types became aliases: an alias of an object type is a `Record<string, unknown>`, so this infers
// `Todo` and is followed as the two above. An interface has no implicit index signature: inference fell back to the
// constraint, and the data was handed where the type lets the package read anything (TACTIQL1352).
export function KeptRecordUnknown() {
  const todo = startQuery().todos({ limit: 3 })[0]!;
  return keepRecordUnknown(todo).text;
}
// A function that does not give back the argument's type only takes the data: what it reads is not told by its type.
export function SavedObject() {
  const todo = startQuery().todos({ limit: 4 })[0]!;
  saveObject(todo);
  return todo.text;
}
export function HashedObject() {
  const todo = startQuery().todos({ limit: 5 })[0]!;
  return hashObject(todo);
}
