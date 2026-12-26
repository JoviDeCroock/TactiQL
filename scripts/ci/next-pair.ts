#!/usr/bin/env node
/**
 * Runs the end-to-end test of examples/next on a runner of CI, `<i>/<n>`: two of its 2n shards at once. The
 * tests add and edit routes of the example, so the second shard runs in a copy of the repository beside this one.
 */
import { spawn } from 'node:child_process';
import { cpSync } from 'node:fs';
import { dirname, join } from 'node:path';

const root = join(import.meta.dirname, '..', '..');
const [index, runners] = process.argv[2]!.split('/').map(Number) as [number, number];
const copy = join(dirname(root), 'second');
// pnpm links the packages of the workspace with relative links: `verbatimSymlinks` keeps them in the copy.
cpSync(root, copy, { recursive: true, verbatimSymlinks: true });

/** Runs a shard and prints what it wrote once it ended, so that the logs of the two do not mix. */
const run = (directory: string, shard: number) =>
  new Promise<boolean>((resolve, reject) => {
    const output: Buffer[] = [];
    const vitest = spawn(
      'pnpm',
      ['--filter', 'tactiql-example-next', 'exec', 'vitest', 'run', '--config', 'vitest.ci.config.ts'],
      {
        cwd: directory,
        env: {
          ...process.env,
          TACTIQL_SHARD: `${shard}/${2 * runners}`,
          TACTIQL_CI_TIMINGS: join(root, '.ci', `next-${shard}.json`),
        },
      },
    );
    vitest.stdout.on('data', (chunk: Buffer) => output.push(chunk));
    vitest.stderr.on('data', (chunk: Buffer) => output.push(chunk));
    vitest.on('error', reject);
    vitest.on('close', (code) => {
      console.log(`Shard ${shard} of ${2 * runners}:\n${Buffer.concat(output).toString()}`);
      resolve(code === 0);
    });
  });

const passed = await Promise.all([run(root, 2 * index - 1), run(copy, 2 * index)]);
if (passed.includes(false)) process.exitCode = 1;
