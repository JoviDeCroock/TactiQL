// next dev with LOADER_OPTION=old, then with LOADER_OPTION=new over the same .next (its
// persistent cache), a module edited in between, as happens when a config's loader options
// change. Prints which options the loader was called with in the second run.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const next = createRequire(import.meta.url).resolve('next/dist/bin/next');
const log = join(here, 'loader-calls.log');
const message = join(here, 'app', 'message.js');

const freePort = () =>
  new Promise((resolve) => {
    const server = createServer().listen(0, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

async function dev(run, option, paths) {
  const port = await freePort();
  const child = spawn(process.execPath, [next, 'dev', '--turbopack', '-p', String(port)], {
    cwd: here,
    env: { ...process.env, LOADER_OPTION: option, REPRO_RUN: run, NEXT_TELEMETRY_DISABLED: '1' },
    detached: true,
    stdio: 'ignore',
  });
  try {
    const deadline = Date.now() + 60_000;
    for (;;) {
      try {
        if ((await fetch(`http://localhost:${port}/`)).ok) break;
      } catch {}
      if (Date.now() > deadline) throw new Error(`run ${run}: next dev did not answer`);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    for (const path of paths) await (await fetch(`http://localhost:${port}${path}`)).text();
    // Let compiles that follow the response (and the cache write) finish.
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  } finally {
    process.kill(-child.pid, 'SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {}
  }
}

const config = join(here, 'next.config.mjs');
const originalConfig = readFileSync(config, 'utf8');
// The config file itself changes between the runs, as an edit of withTactiql's options does.
const configWith = (options) => originalConfig.replace('{ option: process.env.LOADER_OPTION }', JSON.stringify(options).replace(/"(\w+)":/g, '$1: '));
const original = readFileSync(message, 'utf8');
rmSync(join(here, '.next'), { recursive: true, force: true });
rmSync(log, { force: true });
try {
  writeFileSync(config, configWith({ option: 'old' }));
  await dev('1', 'old', ['/', '/other', '/api']);
  // The config and a module change between the runs.
  writeFileSync(config, configWith({ option: 'new', added: true }));
  writeFileSync(message, "export const message = 'two';\n");
  await dev('2', 'new', ['/', '/other', '/api']);
} finally {
  writeFileSync(message, original);
  writeFileSync(config, originalConfig);
}

const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
const second = calls.filter((call) => call.run === '2');
const stale = second.filter((call) => call.options.option !== 'new');
for (const call of second) console.log(`run 2, pid ${call.pid}: ${call.file} with ${JSON.stringify(call.options)}`);
console.log(stale.length ? `STALE: ${stale.length} of ${second.length} loader calls of the second run had the first run's options` : `ok: all ${second.length} loader calls of the second run had the current options`);
process.exitCode = stale.length ? 1 : 0;
