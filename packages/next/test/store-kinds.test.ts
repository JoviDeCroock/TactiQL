/**
 * `currentRender` reads Next.js's private store for the render (its `type`): which renders
 * are a visitor's decides where `<Hydrate>` uses a visitor's options. Every type the
 * installed Next.js declares must be one it knows; a new one fails here, by name, instead of
 * passing silently as some kind (it would be refused as a prerender until then).
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

// What Next.js's server sets before its stores are made.
await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks');
  (globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
});
const { workUnitAsyncStorage } = await import('next/dist/server/app-render/work-unit-async-storage.external');
const { currentRender, requestSignal, STORE_KINDS } = await import('../src/request.ts');

const require = createRequire(import.meta.url);
const declared = (): string[] => {
  const types = readFileSync(
    require.resolve('next/dist/server/app-render/work-unit-async-storage.external.d.ts'),
    'utf8',
  );
  return [...types.matchAll(/readonly type: '([^']+)'/g)].map((match) => match[1]!);
};

describe('the render scopes of the installed Next.js', () => {
  it('loads the published helpers when a server imports them with native ESM', () => {
    // Vitest and bundlers resolve extensionless imports and directories that Node rejects.
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { currentRender } from '@tactiql/next/request';
      import { useInsertHTML } from '@tactiql/next/insert-html';
      if (currentRender() !== undefined || typeof useInsertHTML !== 'function') process.exitCode = 1;
    `,
      ],
      { cwd: import.meta.dirname, encoding: 'utf8' },
    );
    expect(result.status, result.stderr).toBe(0);
  });

  it('knows every store type Next.js declares', () => {
    const types = declared();
    expect(types.length).toBeGreaterThan(5);
    const unknown = types.filter((type) => !(type in STORE_KINDS));
    expect(
      unknown,
      `Next.js has render types tactiql does not know: ${unknown.join(', ')}. Add each to STORE_KINDS in packages/next/src/request.ts, deciding whose its output is.`,
    ).toEqual([]);
  });

  it("says whose each render is: a visitor's request, one visitor's, or shared", () => {
    const kinds = Object.fromEntries(
      declared().map((type) => [type, workUnitAsyncStorage.run({ type } as never, () => currentRender())?.kind]),
    );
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
    expect(workUnitAsyncStorage.run({ type: 'next-17-render' } as never, () => currentRender())).toEqual({
      kind: 'prerender',
      name: 'next-17-render',
    });
  });
});

// Its aborting, when Next.js closes the response, is the Next end-to-end tests' (redirect() and
// notFound() before a <Later> part came, and a query sent in after()).
describe("the signal of a visitor's response", () => {
  it("is none where the render is no visitor's response, or the response already ended", () => {
    expect(requestSignal()).toBeUndefined();
    for (const type of [
      'prerender',
      'prerender-runtime',
      'prerender-client',
      'cache',
      'private-cache',
      'unstable-cache',
    ]) {
      expect(
        workUnitAsyncStorage.run({ type } as never, () => requestSignal()),
        type,
      ).toBeUndefined();
    }
    // after() runs once the response closed: a query sent there runs to its end.
    expect(
      workUnitAsyncStorage.run({ type: 'request', phase: 'after' } as never, () => requestSignal()),
    ).toBeUndefined();
  });

  it('is one per request, aborted once Next.js closed its response, and none after', async () => {
    const { workAsyncStorage } = await import('next/dist/server/app-render/work-async-storage.external');
    const { AfterContext } = await import('next/dist/server/after/after-context');
    const closers: Array<() => void> = [];
    const waited: Promise<unknown>[] = [];
    const afterContext = new AfterContext({
      waitUntil: (promise) => void waited.push(promise),
      onClose: (close) => void closers.push(close),
    });
    const work = { afterContext, route: '/' } as never;
    const visit = { type: 'request', phase: 'render' } as never;
    const other = { type: 'request', phase: 'render' } as never;
    const inside = (store: never) =>
      workAsyncStorage.run(work, () => workUnitAsyncStorage.run(store, () => requestSignal()));
    const signal = inside(visit);
    expect(signal?.aborted).toBe(false);
    // One per request: the HTML pass of the same response reads the same one.
    expect(inside(visit)).toBe(signal);
    expect(inside(other)).not.toBe(signal);
    for (const close of closers) close();
    await Promise.all(waited);
    expect(signal?.aborted).toBe(true);
    // The response is over: what runs now (after()) runs to its end.
    expect(inside(visit)).toBeUndefined();
  });

  it('is none, rather than one that never aborts, where Next.js runs no after() for the request', () => {
    // A request store without Next.js's store for the work of the route: after() refuses.
    expect(
      workUnitAsyncStorage.run({ type: 'request', phase: 'render' } as never, () => requestSignal()),
    ).toBeUndefined();
  });
});
