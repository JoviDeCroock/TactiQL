#!/usr/bin/env node
/**
 * Runs the tests a change can break, instead of the whole suite: `pnpm test:changed [base]`
 * (base: `origin/main`). It builds first (tests of the CLI, the plugins and the examples run
 * the built packages), then runs, with the root config:
 *
 * - the test files changed since the base (committed, staged, unstaged or new);
 * - the tests that import a changed source module, directly or not (`vitest related`);
 * - the tests that read a changed file by path, which no import shows: a fixture project
 *   (`packages/compiler/test/fixtures/<name>/`), an example, the README, the agents' guide,
 *   the skills and the docs; each test file naming the fixture's directory or the file;
 * - the contract tests, always: the CLI's commands and the README's and the guide's
 *   snippets compiled as written, which a change anywhere in the compiler can move.
 *
 * What it still misses: a test that reaches a file through a path it builds at run time
 * (a loop over a directory). Before a merge run the whole suite (`pnpm test`), and the Next
 * e2e (`pnpm --filter nogql-example-next test:e2e`) when packages/next, the runtime's
 * hydration or server modules, the plugins or examples/next changed.
 *
 * `--list` prints what it would run, and why, without running it.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(import.meta.url), '..', '..');
const args = process.argv.slice(2);
const list = args.includes('--list');
const base = args.find((arg) => !arg.startsWith('--')) ?? 'origin/main';

/** Always run: they compile what the README, the guide and the CLI promise, which any compiler change can move. */
const CONTRACT = ['packages/cli/test/cli.test.ts', 'packages/compiler/test/config.test.ts'];

const git = (...rest) => execFileSync('git', rest, { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
const changed = [...new Set([...git('diff', '--name-only', base), ...git('ls-files', '--others', '--exclude-standard')])].filter((file) => existsSync(join(root, file)));

const isTest = (file) => /^(packages|examples)\/[^/]+\/test\/.*\.test\.ts$/.test(file);
const testFiles = () => {
  const out = [];
  for (const group of ['packages', 'examples']) {
    for (const name of readdirSync(join(root, group))) {
      const dir = join(root, group, name, 'test');
      if (!existsSync(dir)) continue;
      const walk = (at) => {
        for (const entry of readdirSync(at, { withFileTypes: true })) {
          if (entry.isDirectory()) {
            if (entry.name !== 'fixtures' && entry.name !== 'node_modules') walk(join(at, entry.name));
          } else if (entry.name.endsWith('.test.ts')) out.push(relative(root, join(at, entry.name)));
        }
      };
      walk(dir);
    }
  }
  return out;
};

/** What a test file must name for a changed file it reads by path to concern it; undefined for a source module (`vitest related` finds those). */
function pathNames(file) {
  const fixture = /^packages\/[^/]+\/test\/fixtures\/([^/]+)/.exec(file);
  if (fixture) return [`fixtures', '${fixture[1]}'`, `fixtures/${fixture[1]}`, `'${fixture[1]}')`];
  const example = /^examples\/([^/]+)\//.exec(file);
  if (example && !isTest(file)) return [`examples', '${example[1]}'`, `examples/${example[1]}`, "readdirSync(examples"];
  if (file === 'README.md') return ['README'];
  if (file === 'packages/cli/agents.md') return ['agents.md', 'agentGuide'];
  if (file.startsWith('skills/')) return ['skills'];
  if (file.startsWith('docs/')) return ["'docs'", 'docs/'];
  return undefined;
}

const reasons = new Map();
const add = (test, why) => {
  if (!reasons.has(test)) reasons.set(test, why);
};
for (const test of CONTRACT) add(test, 'contract');
const sources = [];
const all = testFiles();
// A change to how tests run concerns every test: no subset stands for it.
const setup = changed.filter((file) => /(^|\/)vitest[^/]*\.ts$|^package\.json$|^pnpm-lock\.yaml$/.test(file));
for (const file of changed) {
  if (setup.includes(file) || file.startsWith('scripts/')) continue;
  if (isTest(file)) {
    add(file, 'changed');
    continue;
  }
  const names = pathNames(file);
  if (!names) {
    if (/\.(ts|tsx|mts|js|mjs)$/.test(file) && !file.endsWith('.d.ts')) sources.push(file);
    continue;
  }
  for (const test of all) {
    const text = readFileSync(join(root, test), 'utf8');
    if (names.some((name) => text.includes(name))) add(test, `reads ${file}`);
  }
}

console.log(`Changed since ${base}: ${changed.length} file(s), ${sources.length} source module(s).`);
if (setup.length) console.log(`  ${setup.join(', ')} changed: that concerns every test, run pnpm test.`);
for (const [test, why] of reasons) console.log(`  ${test}  (${why})`);
if (sources.length) console.log(`  and the tests importing: ${sources.join(', ')}`);
if (list) process.exit(0);

const run = (command, rest) => spawnSync(command, rest, { cwd: root, stdio: 'inherit' }).status ?? 1;
let status = run('pnpm', ['build']);
if (status === 0 && reasons.size) status = run('pnpm', ['exec', 'vitest', 'run', ...reasons.keys()]);
if (status === 0 && sources.length) status = run('pnpm', ['exec', 'vitest', 'related', '--run', '--passWithNoTests', ...sources]);
process.exit(status);
