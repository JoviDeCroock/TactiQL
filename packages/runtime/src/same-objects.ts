/**
 * What a new answer to a query leaves unchanged keeps its objects: the result a request brings is
 * compared with the data its key had, and each object and list that is equal is the one the screen
 * shows already. A `memo` row whose data did not change does not render again after a refetch, an
 * effect with it among its dependencies does not run again.
 *
 * The root is always a new object: a result is told from the one before it by its data, and the
 * runtime notes what it knows of an answer by that object.
 */
import type { OperationResult } from '@urql/core';
import { artifactOf } from './index.ts';

/** Objects never kept: a new answer gives a new one in their place, also when it is equal (see `alwaysNew`). */
const renewed = new WeakSet<object>();

/**
 * The object is replaced by each answer, equal or not. For the object a nested feed belongs to: a
 * new one there tells the feed that its parent was answered, and with it page one.
 */
export function alwaysNew(object: unknown): void {
  if (typeof object === 'object' && object !== null) renewed.add(object);
}

type Fields = Record<string, unknown>;

/** Response data is plain objects and lists; a value an exchange made (a `Date`) is taken as it comes. */
function isData(value: unknown): value is object {
  if (typeof value !== 'object' || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === Array.prototype || prototype === null;
}

/**
 * What an item of a list is found by in the list before it, when it moved: its type and `id`, or a
 * connection's edge by its node's. It only picks what to compare: an item is kept when it is equal.
 */
function nameOf(item: unknown): string | undefined {
  if (!isData(item)) return undefined;
  const { id, __typename, node } = item as Fields;
  if (id !== undefined && id !== null) return `${String(__typename)}:${String(id)}`;
  return node === undefined ? undefined : nameOf(node);
}

/** `next`, with the objects and lists of `previous` that are equal in their places; `next` itself is not changed. */
function keep(previous: unknown, next: unknown): unknown {
  if (Object.is(previous, next) || !isData(previous) || !isData(next)) return next;
  if (Array.isArray(next)) return Array.isArray(previous) ? keepItems(previous, next) : next;
  if (Array.isArray(previous)) return next;
  const { value, same } = keepFields(previous as Fields, next as Fields);
  return same && !renewed.has(previous) ? previous : value;
}

/** An object's fields: `same` when it has those of `previous` and no other, each kept. */
function keepFields(previous: Fields, next: Fields): { value: Fields; same: boolean } {
  const names = Object.keys(next);
  let same = names.length === Object.keys(previous).length;
  let value = next;
  for (const name of names) {
    if (!Object.hasOwn(previous, name)) {
      same = false;
      continue;
    }
    const kept = keep(previous[name], next[name]);
    if (!Object.is(kept, previous[name])) same = false;
    if (Object.is(kept, next[name])) continue;
    if (value === next) value = { ...next };
    value[name] = kept;
  }
  return { value, same };
}

/** A list's items: each compared with the item of the same name before, one without a name with the one at its place. */
function keepItems(previous: readonly unknown[], next: readonly unknown[]): readonly unknown[] {
  let places: Map<string, number> | undefined;
  // An item of the list before is compared with one item: two equal ones stay two objects.
  const taken = new Set<number>();
  const from = (item: unknown, index: number): number | undefined => {
    const name = nameOf(item);
    if (name === undefined || (index < previous.length && nameOf(previous[index]) === name)) return index;
    if (!places) {
      places = new Map();
      for (const [at, before] of previous.entries()) {
        const known = nameOf(before);
        if (known !== undefined && !places.has(known)) places.set(known, at);
      }
    }
    return places.get(name);
  };
  let same = previous.length === next.length;
  const value = next.map((item, index) => {
    const at = from(item, index);
    if (at === undefined || at >= previous.length || taken.has(at)) {
      same = false;
      return item;
    }
    taken.add(at);
    const kept = keep(previous[at], item);
    if (!Object.is(kept, previous[index])) same = false;
    return kept;
  });
  if (same && !renewed.has(previous)) return previous;
  return value.every((item, index) => Object.is(item, next[index])) ? next : value;
}

/** A query's new data with what is equal in the data before it kept: a new root, as each answer has. */
export function keepObjects(previous: unknown, next: object): object {
  if (previous === next || !isData(previous) || !isData(next) || Array.isArray(previous) || Array.isArray(next)) return next;
  return keepFields(previous as Fields, next as Fields).value;
}

/**
 * One client's `keepObjects` for the results of its queries, before anything reads them: `before` gives the data the
 * query's key had. One data object of a cache or the network always becomes the same data, however often it is handed
 * out. Not a result with errors, or one after it: a field that failed is null as an empty one is, and what shows it asks
 * by the object whether it failed (`errorsOf`). Nor a query with parts (`<Later>`; `mayComeInParts` says it of one without
 * an artifact): its objects get their fields as the parts come.
 */
export function keeper(): (result: OperationResult, before: () => unknown, mayComeInParts: () => boolean) => void {
  const handedOut = new WeakMap<object, object>();
  const failed = new WeakSet<object>();
  return (result, before, mayComeInParts) => {
    const data: unknown = result.data;
    if (typeof data !== 'object' || data === null) return;
    let kept = handedOut.get(data);
    if (!kept) {
      const previous = before();
      const artifact = artifactOf(result.operation.query);
      const inParts = !!result.hasNext || (artifact ? !!artifact.parts?.length : mayComeInParts());
      if (result.error) failed.add(data);
      kept = result.error || inParts || (typeof previous === 'object' && previous !== null && failed.has(previous)) ? data : keepObjects(previous, data);
      handedOut.set(data, kept);
      handedOut.set(kept, kept);
    }
    if (kept !== data) result.data = kept;
  };
}
