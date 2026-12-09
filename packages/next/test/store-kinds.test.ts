/**
 * `currentRender` reads Next.js's private store for the render (its `type`): which renders
 * are a visitor's decides where `<Hydrate>` uses a visitor's options. Every type the
 * installed Next.js declares must be one it knows; a new one fails here, by name, instead of
 * passing silently as some kind (it would be refused as a prerender until then).
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

// What Next.js's server sets before its stores are made.
await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks');
  (globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
});
const { workUnitAsyncStorage } = await import('next/dist/server/app-render/work-unit-async-storage.external');
const { currentRender, STORE_KINDS } = await import('../src/request.ts');

const require = createRequire(import.meta.url);
const declared = (): string[] => {
  const types = readFileSync(require.resolve('next/dist/server/app-render/work-unit-async-storage.external.d.ts'), 'utf8');
  return [...types.matchAll(/readonly type: '([^']+)'/g)].map((match) => match[1]!);
};

describe('the render scopes of the installed Next.js', () => {
  it('knows every store type Next.js declares', () => {
    const types = declared();
    expect(types.length).toBeGreaterThan(5);
    const unknown = types.filter((type) => !(type in STORE_KINDS));
    expect(unknown, `Next.js has render types nogql does not know: ${unknown.join(', ')}. Add each to STORE_KINDS in packages/next/src/request.ts, deciding whose its output is.`).toEqual([]);
  });

  it('says whose each render is: a visitor\'s request, one visitor\'s, or shared', () => {
    const kinds = Object.fromEntries(declared().map((type) => [type, workUnitAsyncStorage.run({ type } as never, () => currentRender())?.kind]));
    expect(kinds).toEqual({
      request: 'request',
      'prerender-client': 'prerender',
      'validation-client': 'prerender',
      prerender: 'prerender',
      'prerender-runtime': 'private',
      'prerender-legacy': 'prerender',
      cache: 'cache',
      'private-cache': 'private',
      'unstable-cache': 'cache',
      'build-time-generator': 'prerender',
    });
    expect(currentRender()).toBeUndefined();
  });

  it('counts a type it does not know as a prerender, naming it', () => {
    expect(workUnitAsyncStorage.run({ type: 'next-17-render' } as never, () => currentRender())).toEqual({ kind: 'prerender', name: 'next-17-render' });
  });
});
