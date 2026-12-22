import { createContext } from 'react';

// Places of a module that imports no schema, typed so they say nothing of what is read of what they hold.
export const lhCacheAny = new Map<string, any>();
export const lhCacheUnknown = new Map<string, unknown>();
export const lhCacheObject = new Map<string, object>();
export const lhCacheRecord = new Map<string, Record<string, unknown>>();
export const lhCacheTyped = new Map<string, { text: string; done: boolean }>();
export const lhSeen = new Set<unknown>();
export const lhWeak = new WeakMap<object, object>();
export const lhListUnknown: unknown[] = [];
export const lhListObject: object[] = [];
export const lhHolder: { map?: Map<string, unknown>; todo: object | null; loose: unknown } = { todo: null, loose: null };
export const LhCtxUnknown = createContext<unknown>(null);
export const LhCtxObject = createContext<object | null>(null);
export const lhSinkObject = { put(value: object): void { void value; } };
export const lhSinkUnknown = { put(value: unknown): void { void value; } };
declare global { var lhCurrent: object | undefined; }
// Identity only: a key compared, not read.
export const lhMarked = new WeakSet<object>();
export const lhIds = new WeakMap<object, string>();
