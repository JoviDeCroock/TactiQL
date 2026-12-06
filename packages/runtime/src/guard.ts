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

interface Origin {
  operation: string;
  path: readonly string[];
}

const proxies = new WeakMap<object, object>();
const origins = new WeakMap<object, Origin>();
/** Each guard proxy, with the response data it wraps. */
const guarded = new WeakMap<object, object>();

function message(key: string, origin: Origin): string {
  const where = origin.path.length ? ` at ${origin.path.join('.')}` : '';
  return (
    `nogql: "${key}" was read from the data of ${origin.operation}${where}, but the response has no "${key}": ` +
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
    const value = Reflect.get(target, key, receiver);
    if (typeof key !== 'string') return value;
    if (value === undefined && !(key in target) && !isProbe(key)) throw new Error(message(key, origins.get(target)!));
    // A frozen property must be returned as it is (a proxy invariant).
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    if (!descriptor || (descriptor.configurable === false && descriptor.writable === false)) return value;
    const origin = origins.get(target)!;
    return wrap(value, { operation: origin.operation, path: [...origin.path, key] });
  },
};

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

/** Wraps response data in development; returns it as it is in production or when turned off. */
export function guardData<T>(data: T, artifact: OperationArtifact): T {
  if (process.env.NODE_ENV === 'production' || !enabled) return data;
  installCloneSupport((value) => guarded.get(value));
  return wrap(data, { operation: artifact.name, path: [] }) as T;
}
