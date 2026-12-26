/** The plan CI spreads the tests by (scripts/ci/plan.ts): nothing left out, nothing run twice. */
import { describe, expect, it } from 'vitest';
import { partsOf, planOf, quickOf, shareAt, timings, type Timings } from '../../../scripts/ci/plan.ts';

const times: Timings = {
  'slow.test.ts': { seconds: 100, pieces: { a: 40, b: 30, c: 20, d: 5 } },
  'many.test.ts': { seconds: 101, pieces: { long: 40 }, others: { count: 60, seconds: 1 } },
  'one-piece.test.ts': { seconds: 90, pieces: { all: 90 } },
  'uncut.test.ts': { seconds: 80 },
  'quick.test.ts': { seconds: 1 },
};
const files = [...Object.keys(times), 'new.test.ts'];

describe('the plan of the CI shards', () => {
  it.each([1, 2, 3, 7, 40])('puts each file, and each part of a cut one, in one of %i shards', (shards) => {
    const plan = planOf(files, shards, 2, times);
    expect(plan).toHaveLength(shards);
    for (const file of files) {
      const units = plan.filter((shard) => shard.has(file)).map((shard) => shard.get(file));
      const of = units[0]?.of ?? 1;
      expect(
        units.map((part) => part?.part ?? 0).sort((a, b) => a - b),
        file,
      ).toEqual(Array.from({ length: of }, (_, part) => part));
      for (const part of units) expect(part?.of ?? 1, file).toBe(of);
    }
  });

  it('cuts a slow file, not one with a single piece or a quick one', () => {
    const cut = new Set(
      planOf(files, 7, 2, times).flatMap((shard) => [...shard].flatMap(([file, part]) => (part ? [file] : []))),
    );
    expect([...cut].sort()).toEqual(['many.test.ts', 'slow.test.ts', 'uncut.test.ts']);
  });

  it('gives each piece of a file to one of its parts, also a piece that was not measured', () => {
    const pieces = ['a', 'b', 'c', 'd', 'new'];
    const parts = partsOf(pieces, 3, times['slow.test.ts']);
    expect(parts.flatMap(({ items }) => items).sort()).toEqual(pieces);
    expect(parts[0]!.items).toEqual(['a']);
  });

  it('spreads the pieces that have no time of their own evenly', () => {
    const parts = partsOf(
      ['long', ...Array.from({ length: 60 }, (_, index) => `quick ${index}`)],
      2,
      times['many.test.ts'],
    );
    expect(parts.map(({ cost, items }) => [cost, items.length])).toEqual([
      [50, 11],
      [50, 50],
    ]);
  });

  it('is the same in every shard, whatever order the files are found in', () => {
    const measured = Object.keys(timings);
    expect(planOf([...measured].reverse(), 9, 4)).toEqual(planOf(measured, 9, 4));
  });
});

describe('what pnpm test:changed runs', () => {
  it('runs the quickest tests that fit, and those the change edits, and names the others', () => {
    expect(quickOf(files, 90, new Set(), times)).toEqual({
      run: ['quick.test.ts', 'new.test.ts', 'uncut.test.ts'],
      left: ['many.test.ts', 'slow.test.ts', 'one-piece.test.ts'],
    });
    expect(quickOf(files, 90, new Set(['slow.test.ts']), times)).toEqual({
      run: ['quick.test.ts', 'new.test.ts', 'uncut.test.ts', 'slow.test.ts'],
      left: ['many.test.ts', 'one-piece.test.ts'],
    });
    expect(quickOf(files, 1_000, new Set(), times).left).toEqual([]);
  });
});

it('gives `pnpm test:changed` less to do on a busy machine, never nothing', () => {
  expect([0, 5, 10, 20, 90].map((load) => shareAt(load, 10))).toEqual([1, 1, 1, 0.5, 0.25]);
});
