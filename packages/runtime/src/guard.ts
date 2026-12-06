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
import { installCloneSupport } from './clone.ts';
import type { OperationArtifact } from './index.ts';

declare const process: { env: { NODE_ENV?: string } };

let enabled = true;

/** Turns the development guard off (or back on). It is always off in production builds. */
export function setRuntimeGuard(on: boolean): void {
  enabled = on;
}

/**
 * Keys that frameworks, test runners and dev tools probe objects for. Reading them is
 * not a read of query data, so a missing one never throws.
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
  '_store',
  '_owner',
]);

/** `@@iterator`-style and `__proto__`-style keys, array indexes, and the list above. */
function isProbe(key: string): boolean {
  return PROBES.has(key) || key.startsWith('@@') || key.startsWith('__') || key.startsWith('$$') || /^\d+$/.test(key);
}

/** The operation a piece of data came from, and the variables it was started with. */
interface Run {
  artifact: OperationArtifact;
  variables: Readonly<Record<string, unknown>> | undefined;
}

interface Origin {
  run: Run;
  path: readonly string[];
}

const proxies = new WeakMap<object, object>();
const origins = new WeakMap<object, Origin>();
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

function message(key: string, origin: Origin): string {
  const where = origin.path.length ? ` at ${origin.path.join('.')}` : '';
  const { artifact, variables } = origin.run;
  const conditions = artifact.verify?.conditions?.[key];
  if (conditions) {
    // The compiler selected the field under @include/@skip: it saw the read, but the
    // condition the operation was started with said it would not happen.
    const values = conditions.map((name) => `$${name} = ${show(variables?.[name])}`).join(', ');
    return (
      `nogql: "${key}" was read from the data of ${artifact.name}${where}, but the response has no "${key}": ` +
      `the operation selects it only under a condition, and ${started(artifact)} with ${values}. ` +
      'The condition around this read most likely changed after the query started. Compute it before the query starts ' +
      'and keep it unchanged until the read, or read the field in a child component that starts its own query.'
    );
  }
  return (
    `nogql: "${key}" was read from the data of ${artifact.name}${where}, but the response has no "${key}": ` +
    'the compiler did not see this read, so the operation does not select it. ' +
    'Reads the compiler cannot trace usually go through `any`, a cast, or code outside the TypeScript project. ' +
    'Type the value with the generated types so the read is traced (`nogql why <file>:<line>:<column>` shows where a read ends up). ' +
    `If "${key}" is local state rather than data from the server, keep it on a plain object: { ...data, ${key}: value }.`
  );
}

function wrap(value: unknown, origin: Origin): unknown {
  if (typeof value !== 'object' || value === null || guarded.has(value)) return value;
  const known = proxies.get(value);
  if (known) return known;
  origins.set(value, origin);
  const proxy = new Proxy(value, HANDLER);
  proxies.set(value, proxy);
  guarded.set(proxy, value);
  return proxy;
}

const HANDLER: ProxyHandler<object> = {
  get(target, key, receiver) {
    // A check `verifyArguments` left for this very read: nothing runs in between.
    const check = pending;
    pending = undefined;
    const value = Reflect.get(target, key, receiver);
    if (typeof key !== 'string') return value;
    if (value === undefined && !(key in target) && !isProbe(key)) throw new Error(message(key, origins.get(target)!));
    const origin = origins.get(target)!;
    if (check && check.key === key) verify(check, origin);
    // A frozen property must be returned as it is (a proxy invariant).
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    if (!descriptor || (descriptor.configurable === false && descriptor.writable === false)) return value;
    return wrap(value, { run: origin.run, path: [...origin.path, key] });
  },
};

interface Check {
  key: string;
  roots: readonly string[];
  paths: readonly string[];
  args: unknown;
}

let pending: Check | undefined;

/**
 * Compiled code of development builds reads a field whose arguments were hoisted as
 * `data[verifyArguments(key, roots, paths, args)]`: `args` is the argument object the
 * source computes at the read, `paths` pairs a path into it with the variable sent for
 * it, and `roots` names the operations and fragments the read selects in. The guarded
 * `data` reads the key right after this returns, and throws when a value differs from
 * the one the operation was started with: the response belongs to other arguments.
 * Without the guard (production, `setRuntimeGuard(false)`, unguarded data) it is a
 * plain read of the key.
 */
export function verifyArguments(key: string, roots: readonly string[], paths: readonly string[], args: unknown): string {
  if (process.env.NODE_ENV === 'production' || !enabled) return key;
  // A receiver that is not guarded (a copy of the data) leaves the check unclaimed: the
  // next guarded read of any key drops it, and so does the end of this task.
  const check: Check = { key, roots, paths, args };
  pending = check;
  queueMicrotask(() => {
    if (pending === check) pending = undefined;
  });
  return key;
}

/** Equal as variables: the same primitive, or plain objects and arrays with equal entries (undefined ones left out). */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!isPlain(a) || !isPlain(b) || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && a.length !== (b as unknown[]).length) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) if (!sameValue(left[key], right[key])) return false;
  return true;
}

function isPlain(value: unknown): value is object {
  if (typeof value !== 'object' || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === Array.prototype || prototype === null;
}

function verify(check: Check, origin: Origin): void {
  const { artifact, variables } = origin.run;
  for (let index = 0; index < check.paths.length; index += 2) {
    const path = check.paths[index]!;
    const name = check.paths[index + 1]!;
    let expected: { value: unknown; variable: string | undefined } | undefined;
    for (const root of check.roots) {
      if (root === artifact.name) {
        if (variables && Object.hasOwn(variables, name)) expected = { value: variables[name], variable: name };
      } else {
        // A fragment argument: the value or variable the operation binds it to, when it binds one.
        const bound = artifact.verify?.fragments?.[root]?.[name];
        if (bound) expected = 'variable' in bound ? { value: variables?.[bound.variable], variable: bound.variable } : { value: bound.value, variable: undefined };
      }
      if (expected) break;
    }
    if (!expected) continue;
    let actual = check.args;
    for (const step of path.split('.')) actual = typeof actual === 'object' && actual !== null ? (actual as Record<string, unknown>)[step] : undefined;
    if (sameValue(actual, expected.value)) continue;
    const field = check.key.replace(/_[0-9a-f]{8}$/, '');
    const where = origin.path.length ? ` at ${origin.path.join('.')}` : '';
    const sent = expected.variable === undefined ? show(expected.value) : `$${expected.variable} = ${show(expected.value)}`;
    throw new Error(
      `nogql: "${field}" is read from the data of ${artifact.name}${where} with ${path} = ${show(actual)}, but ${started(artifact)} ` +
        `with ${sent} for it: the value changed after that, so the response holds "${field}" for the old value. ` +
        `Compute the value before the ${artifact.kind === 'query' ? 'query starts' : `${artifact.kind} is sent`} and keep it unchanged until the read, ` +
        'or read the field in a child component that receives the value as a prop and starts its own query.',
    );
  }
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
  return ((typeof value === 'object' && value !== null && guarded.get(value)) || value) as T;
}

/**
 * Wraps response data in development; returns it as it is in production or when turned
 * off. `variables` are those the operation was started with, for `verifyArguments`.
 */
export function guardData<T>(data: T, artifact: OperationArtifact, variables?: Readonly<Record<string, unknown>>): T {
  if (process.env.NODE_ENV === 'production' || !enabled) return data;
  installCloneSupport((value) => guarded.get(value));
  return wrap(data, { run: { artifact, variables }, path: [] }) as T;
}
