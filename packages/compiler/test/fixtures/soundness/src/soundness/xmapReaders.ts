import { startQuery } from '../graphql';
import { reexported } from './xmapBarrel';
import * as defs from './xmapDefs';
import { box, byName, fixedBox, handlers, picks, withGetter } from './xmapDefs';

// A Map another module exports and nothing changes: the entries of the keys its key may be.
export function Imported(kind: string) {
  return handlers.get(kind)!(startQuery().todos({ limit: 1 })[0]!);
}
export function Literal() {
  return byName.get('done')!(startQuery().todos({ limit: 2 })[0]!);
}
export function Namespaced(kind: string) {
  return defs.handlers.get(kind)!(startQuery().todos({ limit: 3 })[0]!);
}
export function Reexported(kind: string) {
  return reexported.get(kind)!(startQuery().todos({ limit: 4 })[0]!);
}
// A getter of an object another module exports; an entry picked from one by a computed key.
export function Getter() {
  return withGetter.render(startQuery().todos({ limit: 5 })[0]!);
}
export function Picked(kind: 'done' | 'author') {
  const { [kind]: pick } = picks;
  return pick(startQuery().todos({ limit: 6 })[0]!);
}
// A ref made by hand: what it is made with, and what any module assigns to it (xmapSetter.ts).
export function FixedBox() {
  return fixedBox.current(startQuery().todos({ limit: 7 })[0]!);
}
export function AssignedBox() {
  return box.current(startQuery().todos({ limit: 8 })[0]!);
}
