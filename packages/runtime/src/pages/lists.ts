/**
 * Where the lists a page's value holds lie in the page's data, and whether two pages, two page
 * parameters or two pieces of data are the same.
 */
import { unguarded } from '../guard.ts';

/**
 * Whether two page parameters are the same: `Object.is` for primitives, and by
 * structure for arrays and plain objects (a parameter like `{ offset, size }`).
 */
export function sameParam(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!isPlain(a) || !isPlain(b) || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.hasOwn(b, key) && sameParam((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

function isPlain(value: unknown): value is object {
  if (typeof value !== 'object' || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === Array.prototype || prototype === null;
}

/**
 * Whether two values read from data are the same data: what the page function made of
 * the parent's data before and after it changed identity (a refetch that brought the
 * same page). Query data is compared as the data it wraps.
 */
export function sameData(a: unknown, b: unknown): boolean {
  a = unguarded(a);
  b = unguarded(b);
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.hasOwn(b, key) && sameData((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

/** The key of a list item, by the key fields of its type: its own, or for a connection's edge its node's. */
/**
 * How many items at the end of an offset page its next page was asked for again: an offset
 * feed that asks for one more than it shows (`limit: 11`, next offset `offset + 10`) has the
 * extra one in both pages by design, which is no overlap.
 */
export function lookahead(param: unknown, next: unknown, length: number): number {
  // (For a `{ previous }` feed these are the items at the start of the page: see `aheadOf`.)
  if (typeof param !== 'number' || typeof next !== 'number' || next <= param) return 0;
  return Math.max(0, Math.min(length, length - (next - param)));
}

/**
 * The items of a page its next page was asked for again (see `lookahead`): at the end of the
 * page, or for a `{ previous }` feed, whose next page comes before it in the list, at its start.
 */
export function aheadOf<T>(items: readonly T[], count: number, backward: boolean): readonly T[] {
  if (!count) return [];
  return backward ? items.slice(0, count) : items.slice(items.length - count);
}

export function itemKey(keys: Readonly<Record<string, readonly string[]>>, item: unknown): string | undefined {
  const own = keyOfObject(keys, item);
  if (own !== undefined || typeof item !== 'object' || item === null) return own;
  return keyOfObject(keys, (item as Record<string, unknown>).node);
}

function keyOfObject(keys: Readonly<Record<string, readonly string[]>>, object: unknown): string | undefined {
  if (typeof object !== 'object' || object === null) return undefined;
  const typename = (object as Record<string, unknown>).__typename;
  const names = typeof typename === 'string' ? keys[typename] : undefined;
  if (!names?.length) return undefined;
  const values = names.map((name) => (object as Record<string, unknown>)[name]);
  return values.some((value) => value == null) ? undefined : `${typename as string}:${JSON.stringify(values)}`;
}

/**
 * Where the lists a page's value holds lie in the page's data: the response keys to each
 * array (a connection's `edges`), outside lists. Found by identity: the value is the list,
 * or holds it (`{ list }`, `{ items, total }`, a tuple, two lists), or is made of its items
 * (`list.filter(...)`, `edges.map((edge) => edge.node)`); an object of the data in it
 * (`comments { rows next }`) stands for the lists it holds. When nothing is found so, the
 * lists the compiler saw the pages operation select (`artifact.lists`: keyed items, outside
 * lists) that the data has. Empty when the value has no list of the data.
 */
type Paths = readonly (readonly string[])[];
const locations = new WeakMap<object, { raw: unknown; compiled: Paths | undefined; paths: Paths }>();
const NO_PATHS: Paths = Object.freeze([]);
export function locateAll(data: unknown, value: unknown, compiled?: Paths): Paths {
  if (typeof data !== 'object' || data === null) return NO_PATHS;
  const raw = unguarded(value);
  const known = locations.get(data);
  if (known && known.raw === raw && known.compiled === compiled) return known.paths;
  // The data's objects and arrays outside lists, and the items of its lists (an edge's node too), by identity.
  const nodes = new Map<unknown, string[]>();
  const items = new Map<unknown, string[]>();
  const queue: [unknown, string[]][] = [[data, []]];
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [current, at] = next;
    if (nodes.has(current)) continue;
    nodes.set(current, at);
    if (Array.isArray(current)) {
      for (const item of current) {
        const object = unguarded(item);
        if (typeof object !== 'object' || object === null) continue;
        items.set(object, at);
        const node = unguarded((object as Record<string, unknown>).node);
        if (typeof node === 'object' && node !== null && !items.has(node)) items.set(node, at);
      }
    } else if (at.length < 8) {
      for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
        const object = unguarded(child);
        if (typeof object === 'object' && object !== null) queue.push([object, [...at, key]]);
      }
    }
  }
  const found: string[][] = [];
  const add = (path: string[]) => {
    if (Array.isArray(listAt(data, path)) && !found.some((other) => other.join('.') === path.join('.'))) found.push(path);
  };
  const seen = new Set<unknown>();
  const visit = (current: unknown, depth: number) => {
    const object = unguarded(current);
    if (typeof object !== 'object' || object === null || seen.has(object) || depth > 4) return;
    seen.add(object);
    const at = nodes.get(object);
    if (at) {
      // The data's own list, a connection of it, or an object of it that holds lists
      // (`comments { rows next }`): those, and nothing deeper.
      if (Array.isArray(object)) add(at);
      else if (Array.isArray(unguarded((object as Record<string, unknown>).edges))) add([...at, 'edges']);
      else {
        for (const [key, child] of Object.entries(object)) {
          const inner = unguarded(child);
          if (Array.isArray(inner)) add([...at, key]);
          else if (typeof inner === 'object' && inner !== null && Array.isArray(unguarded((inner as Record<string, unknown>).edges))) add([...at, key, 'edges']);
        }
      }
      return;
    }
    if (Array.isArray(object)) {
      // A list made of a list's items: that list.
      const first = object.map(unguarded).find((item) => typeof item === 'object' && item !== null);
      const source = first === undefined ? undefined : items.get(first);
      if (source) return add(source);
      for (const item of object) visit(item, depth + 1);
      return;
    }
    for (const child of Object.values(object)) visit(child, depth + 1);
  };
  visit(raw, 0);
  if (!found.length && compiled) for (const path of compiled) add([...path]);
  const paths = found.length ? found : NO_PATHS;
  locations.set(data, { raw, compiled, paths });
  return paths;
}

export function listAt(data: unknown, path: readonly string[]): readonly unknown[] | undefined {
  let value = data;
  for (const key of path) value = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;
  return Array.isArray(value) ? value : undefined;
}

/** The data with the items at `drop` left out of the list at `path`, copied along the way. */
export function without(data: unknown, path: readonly string[], drop: ReadonlySet<number>): unknown {
  if (!path.length) return (data as readonly unknown[]).filter((_, index) => !drop.has(index));
  const [head, ...rest] = path;
  const object = data as Record<string, unknown>;
  return { ...object, [head!]: without(object[head!], rest, drop) };
}
