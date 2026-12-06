/**
 * Structured cloning of guarded data, in development only.
 *
 * The development guard hands out proxies, and the structured clone algorithm cannot
 * copy a proxy: `structuredClone(todo)`, `port.postMessage(todo)`,
 * `history.pushState(todo, '')` and IndexedDB's `put(todo)` throw a `DataCloneError`
 * that production code (which gets the plain data) never sees. To keep development
 * and production alike, the guard wraps those APIs once when it first hands out data.
 * Each wrapper calls the original first, untouched; only when that throws a
 * `DataCloneError` and the value holds guarded data does it call the original again,
 * with the guarded parts replaced by the data they wrap. Code that never clones guarded
 * data pays one `try` and sees no difference.
 *
 * Not covered: `postMessage` on another window (`parent`, `opener`, an iframe's
 * `contentWindow`). The browser hands out that window's own function, which nothing in
 * this realm can wrap; pass `unguarded(value)` there. The same holds for a copy of an
 * API taken before the guard first wrapped data (`const push = history.pushState.bind(history)`
 * at startup).
 */

/** Methods whose first argument is copied with the structured clone algorithm. */
const METHODS: readonly (readonly [holder: string, keys: readonly string[]])[] = [
  ['Window', ['postMessage']],
  ['DedicatedWorkerGlobalScope', ['postMessage']],
  ['Worker', ['postMessage']],
  ['MessagePort', ['postMessage']],
  ['BroadcastChannel', ['postMessage']],
  ['ServiceWorker', ['postMessage']],
  ['Client', ['postMessage']],
  ['History', ['pushState', 'replaceState']],
  ['IDBObjectStore', ['put', 'add']],
  ['IDBCursor', ['update']],
];

let installed = false;

/**
 * Wraps every structured-clone API this environment has, once. `targetOf` returns the
 * plain data a guard proxy wraps, or `undefined` for anything else.
 */
export function installCloneSupport(targetOf: (value: object) => object | undefined): void {
  if (installed) return;
  installed = true;
  const global = globalThis as Record<string, unknown>;
  wrapMethod(global, 'structuredClone', targetOf);
  for (const [name, keys] of METHODS) {
    const constructor = global[name];
    if (typeof constructor !== 'function') continue;
    for (const key of keys) {
      // Operations of a global scope (`Window`, `DedicatedWorkerGlobalScope`) live on the
      // global object itself, not on the prototype.
      if (globalThis instanceof constructor) wrapMethod(global, key, targetOf);
      wrapMethod(constructor.prototype as Record<string, unknown>, key, targetOf);
    }
  }
}

function wrapMethod(holder: Record<string, unknown>, key: string, targetOf: (value: object) => object | undefined): void {
  const descriptor = Object.getOwnPropertyDescriptor(holder, key);
  const original = descriptor && 'value' in descriptor ? descriptor.value : undefined;
  if (typeof original !== 'function' || !descriptor!.configurable) return;
  const wrapper = function (this: unknown, ...args: unknown[]): unknown {
    try {
      return original.apply(this, args);
    } catch (error) {
      if ((error as { name?: unknown } | null)?.name !== 'DataCloneError' || !holdsGuarded(args[0], targetOf)) throw error;
      args[0] = withoutGuards(args[0], targetOf);
      return original.apply(this, args);
    }
  };
  Object.defineProperty(wrapper, 'name', { value: original.name });
  Object.defineProperty(wrapper, 'length', { value: original.length });
  Object.defineProperty(holder, key, { ...descriptor, value: wrapper });
}

/** Objects whose properties the structured clone algorithm copies one by one. */
function isOrdinary(value: object): boolean {
  return Object.prototype.toString.call(value) === '[object Object]';
}

/** Whether a guard proxy is anywhere in `value` that the structured clone algorithm would visit. */
function holdsGuarded(value: unknown, targetOf: (value: object) => object | undefined, seen = new Set<object>()): boolean {
  if (typeof value !== 'object' || value === null || seen.has(value)) return false;
  seen.add(value);
  if (targetOf(value)) return true;
  if (value instanceof Map) {
    for (const [key, entry] of value) if (holdsGuarded(key, targetOf, seen) || holdsGuarded(entry, targetOf, seen)) return true;
    return false;
  }
  if (value instanceof Set) {
    for (const entry of value) if (holdsGuarded(entry, targetOf, seen)) return true;
    return false;
  }
  if (!Array.isArray(value) && !isOrdinary(value)) return false;
  for (const key of Object.keys(value)) if (holdsGuarded((value as Record<string, unknown>)[key], targetOf, seen)) return true;
  return false;
}

/**
 * A copy of `value` with every guard proxy replaced by the data it wraps. Containers
 * are copied the way the structured clone algorithm reads them (own enumerable keys,
 * array holes and shared references kept), so cloning the copy gives what cloning the
 * plain data would.
 */
function withoutGuards(value: unknown, targetOf: (value: object) => object | undefined, copies = new Map<object, unknown>()): unknown {
  if (typeof value !== 'object' || value === null) return value;
  const done = copies.get(value);
  if (done !== undefined) return done;
  const target = targetOf(value);
  if (target) {
    const plain = withoutGuards(target, targetOf, copies);
    copies.set(value, plain);
    return plain;
  }
  if (value instanceof Map) {
    const copy = new Map();
    copies.set(value, copy);
    for (const [key, entry] of value) copy.set(withoutGuards(key, targetOf, copies), withoutGuards(entry, targetOf, copies));
    return copy;
  }
  if (value instanceof Set) {
    const copy = new Set();
    copies.set(value, copy);
    for (const entry of value) copy.add(withoutGuards(entry, targetOf, copies));
    return copy;
  }
  const isArray = Array.isArray(value);
  if (!isArray && !isOrdinary(value)) return value;
  const copy: Record<string, unknown> = isArray ? (new Array((value as unknown[]).length) as never) : {};
  copies.set(value, copy);
  for (const key of Object.keys(value)) copy[key] = withoutGuards((value as Record<string, unknown>)[key], targetOf, copies);
  return copy;
}
