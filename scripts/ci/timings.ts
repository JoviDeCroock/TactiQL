#!/usr/bin/env node
/**
 * Records what CI measured in scripts/ci/timings.json, which the plan of the next runs is made from:
 *
 *   node scripts/ci/timings.ts <run id>...
 *
 * Do it when a shard takes much longer than the others (the run's summary has each one's time). Give it five
 * runs or more: one GitHub runner takes up to twice as long as another, and in one run the files a quick
 * runner had look short. The time kept of a file, or a piece of one, is the median. A file nobody measured
 * still runs: the plan counts it as a short one.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Timings, timings } from './plan.ts';

type Measured = { pieces: Record<string, number>; rest: number };

/** What one run measured, by file. */
function measuredBy(run: string): Record<string, Measured> {
  const downloads = mkdtempSync(join(tmpdir(), 'tactiql-timings-'));
  const measured: Record<string, Measured> = {};
  try {
    execFileSync('gh', ['run', 'download', run, '--pattern', 'timings-*', '--dir', downloads], { stdio: 'inherit' });
    for (const name of readdirSync(downloads, { recursive: true, encoding: 'utf8' })) {
      if (!name.endsWith('.json')) continue;
      for (const [file, { seconds, pieces = {} }] of Object.entries(
        JSON.parse(readFileSync(join(downloads, name), 'utf8')) as Timings,
      )) {
        // The parts of a cut file are one file again, whose time besides its pieces counts once.
        const rest = Math.max(0, seconds - Object.values(pieces).reduce((sum, each) => sum + each, 0));
        const before = measured[file];
        measured[file] = { pieces: { ...before?.pieces, ...pieces }, rest: Math.max(rest, before?.rest ?? 0) };
      }
    }
  } finally {
    rmSync(downloads, { recursive: true, force: true });
  }
  return measured;
}

const median = (some: number[]) => {
  const sorted = [...some].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2;
};

const ids = process.argv.slice(2);
if (!ids.length) throw new Error('Usage: node scripts/ci/timings.ts <run id>...');
const runs = ids.map(measuredBy);
const measured: Record<string, Measured> = {};
for (const file of new Set(runs.flatMap((run) => Object.keys(run)))) {
  const of = runs.flatMap((run) => run[file] ?? []);
  const names = new Set(of.flatMap(({ pieces }) => Object.keys(pieces)));
  measured[file] = {
    rest: median(of.map(({ rest }) => rest)),
    pieces: Object.fromEntries(
      [...names].map((name) => [name, median(of.flatMap(({ pieces }) => pieces[name] ?? []))]),
    ),
  };
}
const round = (seconds: number) => Math.round(seconds * 100) / 100;
const all: Timings = Object.fromEntries(Object.entries(timings).filter(([file]) => existsSync(file)));
for (const [file, { pieces, rest }] of Object.entries(measured)) {
  const sum = (some: number[]) => some.reduce((total, each) => total + each, 0);
  const seconds = rest + sum(Object.values(pieces));
  all[file] = { seconds: round(seconds) };
  // Only a file slow enough to be cut needs its pieces, and only the slow ones by name.
  if (seconds < 15) continue;
  const named = Object.entries(pieces)
    .filter(([, each]) => each >= 2)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const others = Object.values(pieces).filter((each) => each < 2);
  all[file].pieces = Object.fromEntries(named.map(([name, each]) => [name, round(each)]));
  if (others.length) all[file].others = { count: others.length, seconds: round(sum(others) / others.length) };
}
const lines = Object.entries(all)
  .sort(([a], [b]) => (a < b ? -1 : 1))
  .map(([file, timing]) => `${JSON.stringify(file)}: ${JSON.stringify(timing)}`);
writeFileSync(new URL('timings.json', import.meta.url), `{\n${lines.join(',\n')}\n}\n`);
console.log(`Recorded ${Object.keys(measured).length} files of ${ids.length === 1 ? 'one run' : `${ids.length} runs`}`);
