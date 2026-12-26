/**
 * How CI spreads tests over its runners (`TACTIQL_SHARD=<i>/<n>`), by the seconds each took on one (timings.json).
 * A shard gets whole test files; a file too slow for one is cut into parts, which `runner.ts` picks its tests by.
 * Everything here depends only on the files and timings.json, so every shard works out the same plan and
 * each test is in exactly one.
 */
import { readFileSync } from 'node:fs';

/**
 * The seconds of a file and, when it is slow, of its pieces (see `piecesOf` in runner.ts): the slow ones by
 * name, and how many `others` there are with the seconds of each, on average.
 */
export interface Timing {
  seconds: number;
  pieces?: Record<string, number>;
  others?: { count: number; seconds: number };
}
export type Timings = Record<string, Timing>;
/** Part `part` of `of` of a file, counted from 0. */
export interface Part {
  part: number;
  of: number;
}
export type Shard = Map<string, Part | undefined>;

export const timings = JSON.parse(readFileSync(new URL('timings.json', import.meta.url), 'utf8')) as Timings;

/** What a file, or a piece of one, that was not measured counts for. */
const UNMEASURED = 5;

/** Puts each item in the bin that has the least so far, the largest items first. */
function pack<T>(
  items: T[],
  bins: number,
  cost: (item: T) => number,
  name: (item: T) => string,
): { cost: number; items: T[] }[] {
  const packed = Array.from({ length: bins }, () => ({ cost: 0, items: [] as T[] }));
  const order = [...items].sort((a, b) => cost(b) - cost(a) || (name(a) < name(b) ? -1 : 1));
  for (const item of order) {
    const least = packed.reduce((a, b) => (b.cost < a.cost ? b : a));
    least.items.push(item);
    least.cost += cost(item);
  }
  return packed;
}

/** The names of the pieces in each part of a file. */
export function partsOf(
  pieces: string[],
  parts: number,
  timing: Timing | undefined,
): { cost: number; items: string[] }[] {
  return pack(
    pieces,
    parts,
    (piece) => timing?.pieces?.[piece] ?? timing?.others?.seconds ?? UNMEASURED,
    (piece) => piece,
  );
}

/** The files, and parts of files, of each shard. `workers`: how many files a shard runs at once. */
export function planOf(files: string[], shards: number, workers: number, times: Timings = timings): Shard[] {
  const seconds = (file: string) => times[file]?.seconds ?? UNMEASURED;
  const total = files.reduce((sum, file) => sum + seconds(file), 0);
  // A file that would keep one worker busy for more than half of a shard's share is cut.
  const longest = Math.max(20, total / (shards * workers) / 2);
  const units: { file: string; part?: Part; cost: number }[] = [];
  for (const file of files) {
    const { pieces: measured, others } = times[file] ?? {};
    // The others stand here without their names: `partsOf` spreads equal ones the same way whatever they are called.
    const pieces = [
      ...Object.keys(measured ?? {}),
      ...Array.from({ length: others?.count ?? 0 }, (_, index) => `other ${index}`),
    ];
    const of = Math.min(measured ? pieces.length : Infinity, shards, Math.ceil(seconds(file) / longest));
    if (of < 2) {
      units.push({ file, cost: seconds(file) });
      continue;
    }
    if (!measured) {
      // Slow, with pieces nobody measured: cut all the same, as if they were equal. The run measures them.
      for (let part = 0; part < of; part++) units.push({ file, part: { part, of }, cost: seconds(file) / of });
      continue;
    }
    // What the file does besides its pieces (imports, hooks) every part does again.
    const parts = partsOf(pieces, of, times[file]);
    const rest = Math.max(0, seconds(file) - parts.reduce((sum, { cost }) => sum + cost, 0));
    parts.forEach(({ cost }, part) => units.push({ file, part: { part, of }, cost: cost + rest }));
  }
  const plan: { cost: number; files: Shard }[] = Array.from({ length: shards }, () => ({ cost: 0, files: new Map() }));
  for (const unit of units.sort(
    (a, b) => b.cost - a.cost || (a.file < b.file ? -1 : a.file > b.file ? 1 : a.part!.part - b.part!.part),
  )) {
    // Vitest runs a file once: no two parts of one in a shard.
    const least = plan.filter(({ files: taken }) => !taken.has(unit.file)).reduce((a, b) => (b.cost < a.cost ? b : a));
    least.files.set(unit.file, unit.part);
    least.cost += unit.cost;
  }
  return plan.map(({ files: planned }) => planned);
}

/** The quickest of `files` that take `budget` seconds together, and besides them those of `always`; quickest first. `left`: the others, slowest first. */
export function quickOf(
  files: string[],
  budget: number,
  always: ReadonlySet<string>,
  times: Timings = timings,
): { run: string[]; left: string[] } {
  const seconds = (file: string) => times[file]?.seconds ?? UNMEASURED;
  const order = [...files].sort((a, b) => seconds(a) - seconds(b) || (a < b ? -1 : 1));
  let taken = 0;
  const run = order.filter((file) => {
    if (always.has(file)) return true;
    taken += seconds(file);
    return taken <= budget;
  });
  const kept = new Set(run);
  return { run, left: order.filter((file) => !kept.has(file)).reverse() };
}

/**
 * The part of a budget of quiet seconds that fits when `load` processes (the load average) want `cores`: each then gets
 * its share of a core. A quarter at least, so that a busy machine still runs the quickest tests.
 */
export const shareAt = (load: number, cores: number): number => Math.min(1, Math.max(1 / 4, cores / load));
