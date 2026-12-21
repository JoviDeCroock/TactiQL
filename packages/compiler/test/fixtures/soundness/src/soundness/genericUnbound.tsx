import { get, pick } from 'lodash';
import { startQuery } from '../graphql';

// Schema data handed to a function of the project at a position of a type parameter that names no schema type
// (`<T>`, `<T extends object>`, `<T extends { id: string }>`), which reads it by a path, a key or a pick: what is read
// is selected, as where the parameter is typed Todo. Each is the data's provenance, not its declared type.
function unboundName<T>(x: T) {
  return String(get(x, 'author.name'));
}
function unboundObjectName<T extends object>(x: T) {
  return String(get(x, 'author.name'));
}
function unboundLooseName<T extends { id: string }>(x: T) {
  return `${x.id} ${String(get(x, 'author.name'))}`;
}
function unboundPicked<T extends object>(x: T) {
  return JSON.stringify(pick(x, ['text', 'done']));
}
class UnboundNamer {
  name<T>(x: T) {
    return String(get(x, 'author.name'));
  }
}
const unboundNamer = new UnboundNamer();
function useUnboundName<T>(x: T) {
  return String(get(x, 'author.name'));
}
function unboundNames<T>(xs: readonly T[]) {
  return xs.map((x) => String(get(x, 'author.name'))).join();
}
function unboundNamesBy<T>(byId: Record<string, T>) {
  return Object.values(byId).map((x) => String(get(x, 'author.name'))).join();
}
function UnboundList<T>({ items }: { items: readonly T[] }) {
  return <ul>{items.map((item, at) => <li key={at}>{String(get(item, 'author.name'))}</li>)}</ul>;
}
function UnboundOne<T>({ item }: { item: T }) {
  return <p>{String(get(item, 'author.name'))}</p>;
}
function unboundHeldName<T>(holder: { row: T; label: string }) {
  return `${holder.label} ${String(get(holder.row, 'author.name'))}`;
}
function unboundHeldNames<T>({ rows }: { rows: readonly T[] }) {
  return rows.map((row) => String(get(row, 'author.name'))).join();
}

export function UnboundGet() {
  return <p>{unboundName(startQuery().todos({ limit: 81 })[0]!)}</p>;
}
export function UnboundObjectGet() {
  return <p>{unboundObjectName(startQuery().todos({ limit: 82 })[0]!)}</p>;
}
export function UnboundLooseGet() {
  return <p>{unboundLooseName(startQuery().todos({ limit: 83 })[0]!)}</p>;
}
export function UnboundPick() {
  return <p>{unboundPicked(startQuery().todos({ limit: 84 })[0]!)}</p>;
}
export function UnboundMethod() {
  return <p>{unboundNamer.name(startQuery().todos({ limit: 85 })[0]!)}</p>;
}
export function UnboundHook() {
  return <p>{useUnboundName(startQuery().todos({ limit: 86 })[0]!)}</p>;
}
export function UnboundListed() {
  return <p>{unboundNames(startQuery().todos({ limit: 87 }))}</p>;
}
export function UnboundRecord() {
  return <p>{unboundNamesBy({ first: startQuery().todos({ limit: 88 })[0]! })}</p>;
}
export function UnboundListProp() {
  return <UnboundList items={startQuery().todos({ limit: 89 })} />;
}
export function UnboundOneProp() {
  return <UnboundOne item={startQuery().todos({ limit: 90 })[0]!} />;
}
export function UnboundHeld() {
  return <p>{unboundHeldName({ row: startQuery().todos({ limit: 96 })[0]!, label: 'first' })}</p>;
}
export function UnboundHeldList() {
  return <p>{unboundHeldNames({ rows: startQuery().todos({ limit: 97 }) })}</p>;
}
