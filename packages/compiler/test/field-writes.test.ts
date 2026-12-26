import { describe, expect, it } from 'vitest';
import { ANY_NAMES, FieldWriteCycles, type FieldWrite } from '../src/analysis/field-writes.ts';

const source = {
  scan: () => ({ writes: [], runs: [], pending: new Set<string>() }),
  callsNow: () => [],
  unknownWrites: (kind: 'assumed' | 'closed'): FieldWrite[] => [
    { target: { self: [] }, names: ANY_NAMES, text: 'walk()', ...(kind === 'assumed' ? { assumed: true } : {}) },
  ],
};

describe('recursive field writes', () => {
  it('keeps simultaneous scans of the same file and position in different compilers independent', () => {
    const first = new FieldWriteCycles();
    const second = new FieldWriteCycles();
    first.summarize('walk', {
      ...source,
      scan() {
        expect(first.summarize('walk', source).writes[0]?.assumed).toBe(true);
        expect(second.summarize('walk', source)).toEqual({ writes: [], callsNow: [] });
        return source.scan();
      },
    });
  });

  it('discards the unfinished scan and its provisional callees when analysis throws', () => {
    const cycles = new FieldWriteCycles();
    expect(() =>
      cycles.summarize('head', {
        ...source,
        scan() {
          cycles.summarize('peer', {
            ...source,
            scan: () => ({ ...source.scan(), pending: new Set(cycles.summarize('head', source).pending) }),
          });
          throw new Error('interrupted');
        },
      }),
    ).toThrow('interrupted');
    const retried = cycles.summarize('head', {
      ...source,
      scan() {
        expect(cycles.summarize('peer', source).pending).toBeUndefined();
        return source.scan();
      },
    });
    expect(retried).toEqual({ writes: [], callsNow: [] });
  });

  it('keeps deep writes, callbacks and their arguments when bounding a recursive path', () => {
    const cycles = new FieldWriteCycles();
    const path = ['a', 'b', 'c', 'd', 'e'];
    const summary = cycles.summarize('walk', {
      ...source,
      scan: () => ({
        writes: [{ target: { param: 0, path }, names: { names: new Set(['n']) }, text: 'box.n++' }],
        runs: [{ index: 1, path, args: [{ param: 0, path }] }],
        pending: new Set(['walk']),
      }),
    });
    const kept = path.slice(0, 4);
    expect(summary.pending).toBeUndefined();
    expect(summary.writes).toEqual([{ target: { param: 0, path: kept }, names: ANY_NAMES, text: 'box.n++' }]);
    expect(summary.runs).toEqual([{ index: 1, path: kept, deep: true, args: [{ param: 0, path: kept, deep: true }] }]);
  });
});
