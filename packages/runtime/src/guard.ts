/**
 * The development guard: data handed out by queries, mutations and subscriptions is
 * wrapped so that reading a field the response does not have throws, instead of
 * silently being `undefined`. The compiler makes every traced read part of the query;
 * a read it could not see (a cast through `any`, code outside the project) is exactly
 * the one that is missing, and this makes it loud in any test or dev session.
 *
 * Bundlers replace `process.env.NODE_ENV`, so in production builds the guard and
 * everything it references are dead code.
 */
import { stringifyVariables } from '@urql/core';
import { installCloneSupport } from './clone.ts';
import type { OperationArtifact } from './index.ts';

declare const process: { env: { NODE_ENV?: string; VITEST?: string } };

/**
 * Whether this runs under a test runner (Vitest, Jest): a missing read there is most often
 * a test's, which the compiler checks but never adds to the app's document (TACTIQL1320).
 */
function inTestRun(): boolean {
  try {
    return process.env.NODE_ENV === 'test' || !!process.env.VITEST;
  } catch {
    return false;
  }
}

/**
 * What TACTIQL1320 says at a test's read of a field the app does not fetch (see test-reads.ts
 * of the compiler): the same sentence here.
 */
export function testReadAdvice(operation: string): string {
  return 'a test cannot add to what the app fetches (its modules are the config\'s "tests"). ' +
    `Read it in the app where ${operation}'s data is shown, or start a query in the test, whose document is the test's own.`;
}

let enabled = true;

/** Turns the development guard off (or back on). It is always off in production builds. */
export function setRuntimeGuard(on: boolean): void {
  enabled = on;
}

/**
 * Keys that frameworks, test runners and dev tools probe objects for. Reading them is
 * not a read of query data, so a missing one never throws. This is the one list: React's
 * development builds (the Flight serializer of server components, and the reconciler of
 * react-dom) read the `_debug*` keys, `_store` and `_owner` of every list and object they
 * serialize or render, `$$typeof` and `then` to tell elements and promises apart, and
 * `toJSON` on the way to JSON; symbols (`Symbol.iterator`, `Symbol.toStringTag`, Node's
 * inspect hook) never reach the check. A GraphQL field of one of these names is still
 * read as usual: only a missing one is let through.
 */
const PROBES = new Set([
  'then',
  'catch',
  'toJSON',
  'toString',
  'toLocaleString',
  'valueOf',
  'constructor',
  'prototype',
  '$$typeof',
  'nodeType',
  'nodeName',
  'tagName',
  'asymmetricMatch',
  'inspect',
  'length',
  '_isMockFunction',
  // React, development builds.
  '_store',
  '_owner',
  '_debugInfo',
  '_debugStack',
  '_debugTask',
  '_debugOwner',
  '_payload',
  '_init',
]);

/** `@@iterator`-style and `__proto__`-style keys, array indexes, and the list above. */
export function isProbe(key: string): boolean {
  return PROBES.has(key) || key.startsWith('@@') || key.startsWith('__') || key.startsWith('$$') || /^\d+$/.test(key);
}

/** The members a module of the app adds to its types of the data, see `ownFields`. */
const OWN = new Set<string>();

/**
 * Compiled code of development builds names here the optional members it reads of the data that the app added itself
 * (`Todo & { highlight?: boolean }`) and that no type of the schema has: one that is missing was never the server's.
 */
export function ownFields(...names: string[]): void {
  if (process.env.NODE_ENV !== 'production') for (const name of names) OWN.add(name);
}

/** The operation a piece of data came from, and the variables it was started with. */
interface Run {
  artifact: OperationArtifact;
  variables: Readonly<Record<string, unknown>> | undefined;
  /**
   * Shown while the data of newer variables loads (`keepPrevious`, or a live query whose
   * variables changed): reads compute the newer arguments, so they are not compared with
   * these, and a field only the newer variables include reads `undefined`.
   */
  stale?: boolean;
  /** Data of a live query (`api.live()`), which computes its variables where it runs: messages say what applies there. */
  live?: boolean;
}

/** What to do about a value that changed after a live query computed its variables. */
const LIVE_ADVICE =
  'Make the value a signal (or a computed of signals): the live query runs again when it changes. A value that is not a signal ' +
  '(a property of a module-level object) is read only when the live query runs: call refetch() on it after changing the value.';

interface Origin {
  run: Run;
  path: readonly string[];
}

const proxies = new WeakMap<object, object>();
const origins = new WeakMap<object, Origin>();
/**
 * The other places an object was reached through, after the first (`origins`): a cache
 * may hand out one object at two places of a response (a normalized cache does, for the
 * same entity), and one proxy stands for it, so `===` holds as it does in production.
 */
const elsewhere = new WeakMap<object, Origin[]>();

/** Whether two origins are the same place of the same operation run. */
const samePlace = (a: Origin, b: Origin) => a.run === b.run && a.path.length === b.path.length && a.path.every((step, index) => step === b.path[index]);
/** Each guard proxy, with the response data it wraps. */
const guarded = new WeakMap<object, object>();

/** How a value prints in a message. */
function show(value: unknown): string {
  if (value === undefined) return 'undefined';
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Where an operation's values are fixed, for messages. */
function started(artifact: OperationArtifact): string {
  return artifact.kind === 'query' ? `${artifact.name} was started` : `the ${artifact.kind} ${artifact.name} was sent`;
}

/**
 * What a key missing from an object of a response in parts says, when a part brings it
 * (`<Later>`, see parts.ts): the part has not come yet, or the response ended without it.
 */
type PartNote = (object: object, path: readonly string[], artifact: OperationArtifact, key: string) => string | undefined;
let partNote: PartNote | undefined;

/** parts.ts tells the guard which keys a part brings (it imports the guard, not the other way round). */
export function notePartKeys(note: PartNote): void {
  partNote = note;
}

function message(key: string, origin: Origin, object?: object): string {
  const where = origin.path.length ? ` at ${origin.path.join('.')}` : '';
  const { artifact, variables } = origin.run;
  const part = object && artifact.parts?.length ? partNote?.(object, origin.path, artifact, key) : undefined;
  if (part) return part;
  const conditions = artifact.verify?.conditions?.[key];
  if (conditions) {
    // The compiler selected the field under @include/@skip: it saw the read, but the
    // condition the operation was started with said it would not happen.
    const values = conditions.map((name) => `$${name} = ${show(variables?.[name])}`).join(', ');
    const contexts = [...new Set(conditions.flatMap((name) => artifact.verify?.contexts?.[name] ?? []))];
    if (contexts.length) {
      // A condition every query computes for itself from a context: the reader is under another provider.
      const names = contexts.join(', ');
      return (
        `tactiql: "${key}" was read from the data of ${artifact.name}${where}, but the response has no "${key}": ` +
        `the operation selects it only under a condition read from ${names} where the query starts, and ${started(artifact)} with ${values}. ` +
        `A provider of ${names} between that component and this one gives this read another value. ` +
        `Provide ${names} above the component that starts the query, or pass the value as a prop.`
      );
    }
    return (
      `tactiql: "${key}" was read from the data of ${artifact.name}${where}, but the response has no "${key}": ` +
      `the operation selects it only under a condition, and ${started(artifact)} with ${values}. ` +
      (origin.run.live
        ? `The condition around this read changed after the live query computed its variables. ${LIVE_ADVICE}`
        : 'The condition around this read most likely changed after the query started. Compute it before the query starts ' +
          'and keep it unchanged until the read, or read the field in a child component that starts its own query.')
    );
  }
  return (
    `tactiql: "${key}" was read from the data of ${artifact.name}${where}, but the response has no "${key}": ` +
    'the compiler did not see this read, so the operation does not select it. ' +
    (inTestRun() ? `If this read is in a test: ${testReadAdvice(artifact.name)} ` : '') +
    'Reads the compiler cannot trace usually go through `any`, a cast, or code outside the TypeScript project. ' +
    'Type the value with the generated types so the read is traced (`npx --no -- tactiql why <file>:<line>:<column>` shows where a read ends up). ' +
    `If "${key}" is local state rather than data from the server, keep it on a plain object ({ ...data, ${key}: value }), or ask for it where it may be missing ('${key}' in data ? data.${key} : undefined). ` +
    // The guard only exists in development builds, where a build or test cache can hold a module compiled before.
    'Or the running code was compiled before this read was written (a stale build or test cache): restart the dev ' +
    'server, or clear the test cache (vitest --clearCache); `npx --no -- tactiql print` shows the document as the source is now.'
  );
}

/** Whether two runs are the same request: a refetch, or another render of it. */
function sameRequest(a: Run, b: Run): boolean {
  if (a.artifact !== b.artifact || a.live !== b.live) return false;
  return a.variables === b.variables || show(a.variables) === show(b.variables);
}

/**
 * Notes where an object that has a proxy already was reached now. The newest run of a request takes
 * the place of those before it: an object a new answer leaves as it was (see same-objects.ts) is that
 * answer's, and a query asked again all day leaves one origin, not one per answer.
 */
function noteOrigin(value: object, origin: Origin): void {
  const first = origins.get(value)!;
  if (samePlace(first, origin)) return;
  const others = elsewhere.get(value);
  if (others?.some((other) => samePlace(other, origin))) return;
  const [head, ...rest] = [...[first, ...(others ?? [])].filter((other) => other.run === origin.run || !sameRequest(other.run, origin.run)), origin];
  origins.set(value, head!);
  if (rest.length) elsewhere.set(value, rest);
  else elsewhere.delete(value);
}

function wrap(value: unknown, origin: Origin): unknown {
  // Response data is plain objects and lists. A value an exchange of the app made (a `Date`
  // for a custom scalar) is a value as it is: its methods need the object itself, not a proxy.
  if (!isPlain(value) || guarded.has(value)) return value;
  const known = proxies.get(value);
  if (known) {
    noteOrigin(value, origin);
    return known;
  }
  origins.set(value, origin);
  const proxy = new Proxy(value, HANDLER);
  proxies.set(value, proxy);
  guarded.set(proxy, value);
  return proxy;
}

/** Whether a value is objects of the schema: each says its type. */
function holdsObjects(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(holdsObjects);
  return typeof value === 'object' && value !== null && '__typename' in value;
}

const HANDLER: ProxyHandler<object> = {
  get(target, key, receiver) {
    const value = Reflect.get(target, key, receiver);
    if (typeof key !== 'string') return value;
    const origin = origins.get(target)!;
    // A list has no fields: what is read of it by name is a probe (React's reconciler reads
    // `type` and `key` of any object child, lists too), never a field of the response.
    if (value === undefined && !(key in target) && !Array.isArray(target) && !isProbe(key) && !OWN.has(key)) {
      // Shown while the data of newer variables loads (a live query whose condition changed):
      // a field those variables include and these did not is not there yet.
      if (origin.run.stale) return undefined;
      throw new Error(message(key, origin, target));
    }
    // A frozen property must be returned as it is (a proxy invariant).
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    if (!descriptor || (descriptor.configurable === false && descriptor.writable === false)) return value;
    // What a custom scalar holds is the server's own: a key it lacks is `undefined`, as in production.
    const scalar = origin.run.artifact.verify?.scalars?.[key];
    if (scalar || (scalar === false && !holdsObjects(value))) return value;
    return wrap(value, { run: origin.run, path: [...origin.path, key] });
  },
};

/**
 * Compiled code of development builds reads a field whose arguments were hoisted as
 * `receiver[verifyArguments(receiver, key, roots, paths, args)]`, with the receiver
 * evaluated once: `args` is the argument object the source computes at the read,
 * `paths` pairs a path into it with the variable sent for it, and `roots` names the
 * operations and fragments the read selects in. When the receiver is guarded data, its
 * values are compared here with those the operation was started with, and a difference
 * throws: the response belongs to other arguments. The check belongs to this one read
 * and nothing is left behind for another. A receiver the guard does not wrap (a copy of
 * the data), production, and `setRuntimeGuard(false)` make it a plain read of the key.
 */
export function verifyArguments(receiver: unknown, key: string, roots: readonly Root[], paths: readonly Named[], args: unknown): string {
  // A fixture of `mock()` answers the read from the arguments (see `testing.ts`).
  if (typeof receiver === 'object' && receiver !== null) mockReads.get(receiver)?.(key, args);
  if (process.env.NODE_ENV === 'production' || !enabled) return key;
  const target = typeof receiver === 'object' && receiver !== null ? guarded.get(receiver) : undefined;
  if (!target) return key;
  const check = { key, roots, paths, args };
  const others = elsewhere.get(target);
  if (!others) {
    verify(check, origins.get(target)!);
    return key;
  }
  // One object at several places: which one this read came through cannot be told, so
  // the read passes when its arguments are those of any of them, and throws only when
  // they are those of none (never wrongly).
  let failure: unknown;
  for (const origin of [origins.get(target)!, ...others]) {
    try {
      verify(check, origin);
      return key;
    } catch (error) {
      failure ??= error;
    }
  }
  throw failure;
}

/**
 * The fixtures of `mock()`, each with what takes the arguments of the read about to be
 * made on it: compiled code computes them in `verifyArguments` just before the read.
 */
export const mockReads = new WeakMap<object, (key: string, args: unknown) => void>();

/** What `mockLive()` puts in a live query's signals in place of what its client answers. */
export interface MockedState {
  readonly data: unknown;
  readonly loading: boolean;
  readonly error: Error | undefined;
}

/**
 * Each live query of `api.live()` (`signals.ts`), with what shows a mocked state in its
 * signals, or with `undefined` the client's answers again. Here, so `testing.ts` reaches
 * it without loading the signals entry.
 */
export const liveMocks = new WeakMap<object, (state: MockedState | undefined) => void>();

/** An operation by name, or a fragment with the places inside it of the object a read is made on. */
type Root = string | readonly string[];

/**
 * In `paths`, after each argument path: the variable every root names it by, or the name
 * each root has for it, in the order of `roots` ('' where a root sends none there). A
 * nested feed's page function reads page one through its parent's fragment and later
 * pages through the pages operation, which name the same argument apart.
 */
type Named = string | readonly string[];

interface Check {
  key: string;
  roots: readonly Root[];
  paths: readonly Named[];
  args: unknown;
}

/**
 * Equal as variables: the same primitive, or plain objects and arrays with equal entries
 * (undefined ones left out). Numbers compare as they are sent: `-0` is `0` in JSON, and
 * `NaN` is the same `NaN`.
 */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b || (Number.isNaN(a) && Number.isNaN(b))) return true;
  if (!isPlain(a) || !isPlain(b) || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && a.length !== (b as unknown[]).length) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) if (!sameValue(left[key], right[key])) return false;
  return true;
}

/**
 * What an operation was started with: its variables as the request sends them, so that
 * a value changed in place afterwards (`filter.done = true`, `since.setDate(2)` on a
 * `Date` a custom scalar keeps) is compared with what was sent, not with itself. Each
 * variable is kept, an undefined one too (it stands for the default of its definition).
 */
function snapshot(variables: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const sent = serialized(variables) as Record<string, unknown>;
  const copy: Record<string, unknown> = {};
  for (const name of Object.keys(variables)) copy[name] = sent[name];
  return copy;
}

/**
 * A value exactly as urql writes it into the request (its fetch exchange and GET URLs
 * both use `stringifyVariables`), read back as plain data: `toJSON()` called without a
 * key (a `Date` becomes its ISO string), holes and undefined entries of arrays `null`,
 * undefined values, functions and symbols left out of objects, a value that refers to
 * itself `null`. Comparing these compares what goes over the wire, nothing else. A file
 * or blob in plain objects and arrays (a multipart upload, which urql writes as `null`
 * and sends as a part of its own) stands for its name, type, size and last change.
 */
function serialized(value: unknown): unknown {
  const written = stringifyVariables(describeFiles(value, new Set()));
  return written === '' ? undefined : JSON.parse(written);
}

/** The value with each `File` or `Blob` in plain objects and arrays as a description of it; the value itself when it has none. */
function describeFiles(value: unknown, seen: Set<object>): unknown {
  if (typeof value !== 'object' || value === null) return value;
  if (typeof Blob !== 'undefined' && value instanceof Blob) {
    const file = value as Blob & { name?: string; lastModified?: number };
    const name = typeof file.name === 'string' ? `${file.name} ` : '';
    const modified = typeof file.lastModified === 'number' ? `, modified ${new Date(file.lastModified).toISOString()}` : '';
    return `[file ${name}(${file.size} bytes, ${file.type || 'no type'}${modified})]`;
  }
  if (!isPlain(value) || seen.has(value)) return value;
  seen.add(value);
  let copy: Record<string, unknown> | unknown[] | undefined;
  for (const [key, entry] of Object.entries(value)) {
    const described = describeFiles(entry, seen);
    if (described === entry) continue;
    copy ??= Array.isArray(value) ? [...value] : { ...value };
    (copy as Record<string, unknown>)[key] = described;
  }
  seen.delete(value);
  return copy ?? value;
}

export function isPlain(value: unknown): value is object {
  if (typeof value !== 'object' || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === Array.prototype || prototype === null;
}

/** No binding can be told for this read: the check skips it. */
const UNKNOWN = Symbol('unknown');

/**
 * How a fragment the operation spreads with different values binds an argument for a
 * read made on the data at `path` (list indexes left out): through each spread whose
 * response path, followed by the place of the receiver inside the fragment (`places`,
 * which the compiler knows for each read), is exactly that path. When the spreads that
 * fit bind it differently, or the compiler gave no place, which one the data came from
 * cannot be told, and the check skips it rather than guess. Data under no spread of it
 * binds nothing.
 */
function spreadBinding(artifact: OperationArtifact, root: string, places: readonly string[], name: string, path: readonly string[], key: string) {
  const spreads = artifact.verify?.spreads?.[root];
  if (!spreads) return undefined;
  if (!places.length || places.includes('?')) return UNKNOWN;
  // Response keys are GraphQL names, which never start with a digit; list indexes do.
  const keys = responseKeys(path);
  // A key of a site's own names that site; any other key, the spreads without keys of their own.
  const own = spreads.some((spread) => ownsKey(spread, key));
  let found: Bound | undefined;
  let fits = false;
  for (const spread of spreads) {
    if (own ? !ownsKey(spread, key) || !through(spread, places, keys, true) : spread.keys || !through(spread, places, keys, false)) continue;
    const bound = spread.args[name];
    if (fits && JSON.stringify(bound) !== JSON.stringify(found)) return UNKNOWN;
    fits = true;
    found = bound;
  }
  return found;
}

type Bound = { variable: string } | { value: unknown };
type Spread = NonNullable<NonNullable<OperationArtifact['verify']>['spreads']>[string][number];

const responseKeys = (path: readonly string[]) => path.filter((step) => !/^\d/.test(step)).join('.');
const ownsKey = (spread: Spread, key: string) => !!spread.keys && Object.values(spread.keys).includes(key);

/**
 * Whether data at the response path `keys` is at one of a read's places inside a spread:
 * with `own`, a site with keys of its own has the objects on the way under those keys.
 */
function through(spread: Spread, places: readonly string[], keys: string, own: boolean): boolean {
  const at = spread.path.join('.');
  return places.some((place) => {
    const steps = own && spread.keys && place ? place.split('.').map((step) => spread.keys![step] ?? step).join('.') : place;
    return [at, steps].filter(Boolean).join('.') === keys;
  });
}

/**
 * For a read under a shared key that does not match what it was sent with: a site at the
 * same place with a key of its own for it, bound to the value the read computes. The
 * component was rendered there and read the shared key: the hidden prop that names its
 * keys did not reach it.
 */
function droppedKeys(
  artifact: OperationArtifact,
  check: Check,
  path: readonly string[],
  named: Named,
  actual: unknown,
  sent: (bound: Bound) => unknown,
): { site: string; key: string } | undefined {
  const keys = responseKeys(path);
  for (const [at, entry] of check.roots.entries()) {
    const [root, ...places] = typeof entry === 'string' ? [entry] : entry;
    const name = typeof named === 'string' ? named : named[at];
    if (!name) continue;
    for (const spread of artifact.verify?.spreads?.[root!] ?? []) {
      const key = spread.keys?.[check.key];
      if (!key || !spread.site || !through(spread, places, keys, false)) continue;
      const bound = spread.args[name];
      if (bound && sameValue(sent(bound), actual)) return { site: spread.site, key };
    }
  }
  return undefined;
}

/**
 * A read under a shared key where every spread of its fragment at its place is a site with
 * a key of its own for it: the data came from such a site, and the component read the
 * shared key, which holds another site's value. The hidden prop did not reach it.
 */
function keyedOnly(artifact: OperationArtifact, check: Check, path: readonly string[]): { site: string; key: string } | undefined {
  const keys = responseKeys(path);
  for (const entry of check.roots) {
    if (typeof entry === 'string') continue;
    const [root, ...places] = entry;
    if (!places.length || places.includes('?')) continue;
    const here = (artifact.verify?.spreads?.[root!] ?? []).filter((spread) => through(spread, places, keys, false));
    if (!here.length || here.some((spread) => !spread.keys?.[check.key])) continue;
    const site = here.find((spread) => spread.site);
    if (site) return { site: site.site!, key: site.keys![check.key]! };
  }
  return undefined;
}

function verify(check: Check, origin: Origin): void {
  if (origin.run.stale) return;
  const { artifact, variables } = origin.run;
  const keyed = keyedOnly(artifact, check, origin.path);
  if (keyed) {
    const field = check.key.replace(/_[0-9a-f]{8}$/, '');
    const where = origin.path.length ? ` at ${origin.path.join('.')}` : '';
    throw new Error(
      `tactiql: "${field}" is read from the data of ${artifact.name}${where} under "${check.key}", which another site's value is under: ` +
        `the site at ${keyed.site} renders this component and passes it the key "${keyed.key}" for it in the prop $tactiql, which did not reach ` +
        'the component. Render the component by name in JSX there, and pass its props on without rebuilding them (cloneElement, ' +
        'createElement or a wrapper that builds new props drop it).',
    );
  }
  const defaults = artifact.verify?.defaults;
  // A variable left out (or undefined) is the default of its definition in the document.
  const sentValue = (name: string) => (variables?.[name] === undefined ? defaults?.[name] : variables[name]);
  for (let index = 0; index < check.paths.length; index += 2) {
    const path = check.paths[index] as string;
    const named = check.paths[index + 1]!;
    let expected: { value: unknown; variable: string | undefined } | undefined;
    let unknown = false;
    for (const [at, entry] of check.roots.entries()) {
      const [root, ...places] = typeof entry === 'string' ? [entry] : entry;
      const name = typeof named === 'string' ? named : named[at];
      if (!name) continue;
      if (root === artifact.name) {
        if ((variables && Object.hasOwn(variables, name)) || (defaults && Object.hasOwn(defaults, name))) expected = { value: sentValue(name), variable: name };
      } else {
        // A fragment argument: the value or variable the operation binds it to, when it binds one.
        const bound = artifact.verify?.fragments?.[root!]?.[name] ?? spreadBinding(artifact, root!, places, name, origin.path, check.key);
        if (bound === UNKNOWN) unknown = true;
        else if (bound) expected = 'variable' in bound ? { value: sentValue(bound.variable), variable: bound.variable } : { value: bound.value, variable: undefined };
      }
      if (expected || unknown) break;
    }
    if (!expected) continue;
    let actual = check.args;
    for (const step of path.split('.')) actual = typeof actual === 'object' && actual !== null ? (actual as Record<string, unknown>)[step] : undefined;
    // The value the read computes, as it would be sent: what the variables were kept as.
    actual = serialized(actual);
    if (sameValue(actual, expected.value)) continue;
    const field = check.key.replace(/_[0-9a-f]{8}$/, '');
    const where = origin.path.length ? ` at ${origin.path.join('.')}` : '';
    const sent = expected.variable === undefined ? show(expected.value) : `$${expected.variable} = ${show(expected.value)}`;
    const contexts = expected.variable === undefined ? undefined : artifact.verify?.contexts?.[expected.variable];
    if (contexts?.length) {
      // A value every query computes for itself from a context: the reader is under another provider.
      const names = contexts.join(', ');
      throw new Error(
        `tactiql: "${field}" is read from the data of ${artifact.name}${where} with ${path} = ${show(actual)}, but ${started(artifact)} ` +
          `with ${sent} for it, read from ${names} where the query starts: a provider of ${names} between that component and this one ` +
          `gives this read another value. Provide ${names} above the component that starts the query, or pass the value as a prop.`,
      );
    }
    const dropped = droppedKeys(artifact, check, origin.path, named, actual, (bound) => ('variable' in bound ? sentValue(bound.variable) : bound.value));
    if (dropped) {
      throw new Error(
        `tactiql: "${field}" is read from the data of ${artifact.name}${where} under "${check.key}", which holds it for ${path} = ${show(expected.value)}, ` +
          `with ${path} = ${show(actual)}: the site at ${dropped.site} renders this component with ${path} = ${show(actual)} and passes it the key ` +
          `"${dropped.key}" for it in the prop $tactiql, which did not reach the component. Render the component by name in JSX there, and pass ` +
          'its props on without rebuilding them (cloneElement, createElement or a wrapper that builds new props drop it).',
      );
    }
    throw new Error(
      `tactiql: "${field}" is read from the data of ${artifact.name}${where} with ${path} = ${show(actual)}, but ${started(artifact)} ` +
        `with ${sent} for it: the value changed after that, so the response holds "${field}" for the old value. ` +
        (origin.run.live
          ? LIVE_ADVICE
          : `Compute the value before the ${artifact.kind === 'query' ? 'query starts' : `${artifact.kind} is sent`} and keep it unchanged until the read, ` +
            'or read the field in a child component that receives the value as a prop and starts its own query.'),
    );
  }
}

/** The states `verifyHeld` spoke about, by component and state: it says it once. */
const heldSaid = new Set<string>();

/**
 * A development check the compiler adds after a `useState` it follows (one its component sets
 * with the data of a query it starts): `held` is the state, `current` what the component
 * declares from the query's data this render. When the state holds an object of an earlier
 * result of that query (a refetch, other variables) that the current one does not have at the
 * same place, it says so once per component and state: the state shows the values the object
 * had when it was set. Nothing in production or with the guard off.
 */
export function verifyHeld(held: unknown, current: readonly unknown[], name: string, component: string): void {
  if (process.env.NODE_ENV === 'production' || !enabled) return;
  if (typeof held !== 'object' || held === null) return;
  const raw = guarded.get(held) ?? held;
  const origin = origins.get(raw);
  const said = `${component}\0${name}`;
  if (!origin || heldSaid.has(said)) return;
  for (const value of current) {
    if (typeof value !== 'object' || value === null) continue;
    const now = guarded.get(value) ?? value;
    const place = origins.get(now);
    if (!place || place.run.artifact.name !== origin.run.artifact.name) continue;
    if (place.run === origin.run) return;
    // The same object in the current result (a cache that keeps objects it did not change): current.
    if (place.path.every((step, index) => origin.path[index] === step)) {
      let at: unknown = now;
      for (const step of origin.path.slice(place.path.length)) at = typeof at === 'object' && at !== null ? (at as Record<string, unknown>)[step] : undefined;
      if (at === raw) return;
    }
    heldSaid.add(said);
    const typename = typeof (raw as { __typename?: unknown }).__typename === 'string' ? (raw as { __typename: string }).__typename : 'an object';
    console.warn(
      `tactiql: "${name}" in ${component} holds ${typename === 'an object' ? typename : `a ${typename}`} of an earlier result of ${origin.run.artifact.name}: ` +
        'it shows the values it had when it was set. Keep its id in state and look it up in the current data to show the current one.',
    );
    return;
  }
}

/**
 * Marks guarded data as shown in place of the data of newer variables (`keepPrevious`),
 * or as current again. Does nothing to data the guard does not wrap.
 */
export function markStale(value: unknown, stale: boolean): void {
  // Production wraps nothing: returning first lets a bundler drop the guard's maps and proxies.
  if (process.env.NODE_ENV === 'production') return;
  const target = typeof value === 'object' && value !== null ? guarded.get(value) : undefined;
  const run = target && origins.get(target)?.run;
  if (run && !!run.stale !== stale) run.stale = stale;
}

/**
 * The variables an operation is sent with, as the guard compares them later: a copy in
 * development, taken when the operation starts (see `guardData`).
 */
export function sentVariables<T extends Readonly<Record<string, unknown>> | undefined>(variables: T): T {
  if (process.env.NODE_ENV === 'production' || !enabled || !variables) return variables;
  return snapshot(variables) as T;
}

/**
 * The response data a guarded value wraps. Anything else, and every value in
 * production, is returned as it is.
 *
 * The structured clone algorithm cannot copy the guard's proxies. The guard wraps
 * `structuredClone`, `postMessage` (of workers, ports, broadcast channels, service
 * workers and the current window), `history.pushState`/`replaceState` and IndexedDB's
 * `put`/`add`/`update` so they copy guarded data like the plain data. Two places it
 * cannot reach still throw `DataCloneError` in development only: `postMessage` on
 * another window (`parent`, `opener`, an iframe's `contentWindow`), and a reference to
 * one of those functions taken before the first query returned data. Pass
 * `unguarded(value)` there.
 */
export function unguarded<T>(value: T): T {
  if (process.env.NODE_ENV === 'production') return value;
  return ((typeof value === 'object' && value !== null && guarded.get(value)) || value) as T;
}

/**
 * Guards `value` as data read at the place `like` was: `like` is response data the guard
 * wrapped (or the data it wraps), `value` the same object patched by an optimistic overlay
 * (a copy). Data the guard never wrapped is returned as it is.
 */
export function guardAs<T>(value: T, like: unknown): T {
  if (process.env.NODE_ENV === 'production') return value;
  const origin = typeof like === 'object' && like !== null ? origins.get(unguarded(like)) : undefined;
  return origin ? (wrap(value, origin) as T) : value;
}

/**
 * Wraps response data in development; returns it as it is in production or when turned
 * off. `variables` are those the operation was started with, for `verifyArguments`; they
 * are copied here, so the caller hands them over when the operation starts.
 */
export function guardData<T>(data: T, artifact: OperationArtifact, variables?: Readonly<Record<string, unknown>>, live = false): T {
  if (process.env.NODE_ENV === 'production' || !enabled) return data;
  installCloneSupport((value) => guarded.get(value));
  const run: Run = { artifact, variables: variables && snapshot(variables) };
  if (live) run.live = true;
  return wrap(data, { run, path: [] }) as T;
}
