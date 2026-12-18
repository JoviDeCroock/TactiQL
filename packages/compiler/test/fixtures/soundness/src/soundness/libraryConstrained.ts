import { doneOnly, treeConcrete, treeGeneric, namedAndIndexed, intersected, eitherOf, maybeDone, textOrCall } from 'constrained-package';
import { startQuery } from '../graphql';

// Rows handed to a package's function at a type parameter with a constraint that names fields: those fields are read,
// as where the parameter is typed by the constraint itself, whether or not what it returns carries the rows' type. A
// constraint that refers to its own type parameter (a tree) is read again there, as the same recursive type is, to the
// same depth and with the same TACTIQL1017 where it stops.

export function DoneOnly() {
  return doneOnly(startQuery().todos({ limit: 2 })).length;
}
export function TreeConcrete() {
  return treeConcrete(startQuery().todos({ limit: 3 }));
}
export function TreeGeneric() {
  return treeGeneric(startQuery().todos({ limit: 3 }));
}
export function NamedAndIndexed() {
  // @ts-expect-error: the generated Todo is an interface, which TypeScript does not let stand for the constraint's index signature; the constraint is the form under test
  return namedAndIndexed(startQuery().todos({ limit: 4 })).length;
}

// Fields named in an intersection or a union of the constraint.
export function Intersected() {
  return intersected(startQuery().todos({ limit: 5 }));
}
export function EitherOf() {
  return eitherOf(startQuery().todos({ limit: 6 }));
}

// A member no row can be, `undefined` or a function, beside the one that names fields.
export function MaybeDone() {
  return maybeDone(startQuery().todos({ limit: 7 }));
}
export function TextOrCall() {
  return textOrCall(startQuery().todos({ limit: 8 }));
}
