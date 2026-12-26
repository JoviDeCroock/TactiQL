/**
 * QA13: one server api (`stream: true`) asked for the same query in parts by a visitor's render
 * and by a render whose output serves other visitors (a prerender, a `'use cache'` scope) at the
 * same time: the visitor gets the first part, the shared render the complete result, never half.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetHydration } from '../../src/testing.ts';
import { createDeferServer, gate } from '../incremental.ts';

const scope: { now?: { kind: 'request' | 'private' | 'prerender' | 'cache' } } = {};
vi.mock('@tactiql/runtime/request', () => ({
  currentRender: () => scope.now,
  requestSignal: () => undefined,
  rendersInStream: false,
  afterResponse: () => false,
}));
vi.mock('@tactiql/runtime/insert-html', async () => {
  const { createContext, useContext } = await import('react');
  const Inserting = createContext<((render: () => unknown) => void) | undefined>(undefined);
  return { Inserting, useInsertHTML: () => useContext(Inserting) };
});
const { apiOf, page } = await import('./harness.ts');

afterEach(() => {
  scope.now = undefined;
  resetHydration();
});

const quiet = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));
const has = (data: unknown) =>
  'comments' in (JSON.parse(JSON.stringify(data)) as { todo: object }).todo ? 'complete' : 'first part';
/** Calls `api.fetch` as a render of `kind` does (the scope is read when the call starts). */
const within = <T>(kind: 'request' | 'cache' | 'prerender' | 'private', run: () => T): T => {
  scope.now = { kind };
  try {
    return run();
  } finally {
    scope.now = undefined;
  }
};

describe.each(['cache', 'prerender'] as const)("one api asked by a visitor's render and by a %s at once", (shared) => {
  it.each([
    ['the visitor first', true],
    ['the shared render first', false],
  ] as const)(
    '%s: the visitor gets the first part, the shared render waits for the complete result',
    async (_order, visitorFirst) => {
      const upstream = createDeferServer();
      const comments = gate();
      upstream.hold = () => comments.promise;
      const api = apiOf(upstream.fetch, { stream: true });
      const fetch = (kind: 'request' | typeof shared) =>
        within(kind, () => api.fetch(page as never, 't1' as never) as Promise<unknown>);
      let kept: string | undefined;
      let visitor: Promise<unknown>;
      let keeping: Promise<unknown>;
      if (visitorFirst) {
        visitor = fetch('request');
        keeping = fetch(shared);
      } else {
        keeping = fetch(shared);
        visitor = fetch('request');
      }
      void keeping.then(
        (data) => (kept = has(data)),
        (error: Error) => (kept = `rejected: ${error.message}`),
      );
      const first = await visitor;
      await quiet();
      // What a cache would store had the shared render's call settled here.
      expect({ visitor: has(first), kept }).toEqual({ visitor: 'first part', kept: undefined });
      comments.release();
      await quiet();
      expect({ visitor: has(first), kept, requests: upstream.requests.length }).toEqual({
        visitor: 'complete',
        kept: 'complete',
        requests: expect.any(Number),
      });
      expect(upstream.requests.length).toBeLessThanOrEqual(2);
    },
  );

  it('the shared render asks after the visitor has the first part (the response still open): it waits for the complete result', async () => {
    const upstream = createDeferServer();
    const comments = gate();
    upstream.hold = () => comments.promise;
    const api = apiOf(upstream.fetch, { stream: true });
    const first = await within('request', () => api.fetch(page as never, 't1' as never) as Promise<unknown>);
    expect(has(first)).toBe('first part');
    let kept: string | undefined;
    void within(shared, () => api.fetch(page as never, 't1' as never) as Promise<unknown>).then(
      (data) => (kept = has(data)),
      (error: Error) => (kept = `rejected: ${error.message}`),
    );
    await quiet();
    expect(kept).toBeUndefined();
    comments.release();
    await quiet();
    expect({ kept, requests: upstream.requests.length }).toEqual({ kept: 'complete', requests: expect.any(Number) });
  });
});
