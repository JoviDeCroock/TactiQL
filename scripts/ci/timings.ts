#!/usr/bin/env node
/**
 * Records what CI measured in scripts/ci/timings.json, which the plan of the next runs is made from:
 *
 *   node scripts/ci/timings.ts <run id>
 *
 * Do it when a shard takes much longer than the others (the run's summary has each one's time). A file
 * nobody measured still runs: the plan counts it as a short one.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Timing, type Timings, timings } from './plan.ts';

const [run] = process.argv.slice(2);
if (!run) throw new Error('Usage: node scripts/ci/timings.ts <run id>');
const downloads = mkdtempSync(join(tmpdir(), 'tactiql-timings-'));
const measured: Record<string, Timing & { rest: number }> = {};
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
      measured[file] = {
        seconds: 0,
        pieces: { ...before?.pieces, ...pieces },
        rest: Math.max(rest, before?.rest ?? 0),
      };
    }
  }
} finally {
  rmSync(downloads, { recursive: true, force: true });
}
const round = (seconds: number) => Math.round(seconds * 100) / 100;
const all: Timings = Object.fromEntries(Object.entries(timings).filter(([file]) => existsSync(file)));
for (const [file, { pieces = {}, rest }] of Object.entries(measured)) {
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
console.log(`Recorded ${Object.keys(measured).length} files of run ${run}`);
