#!/usr/bin/env node
// Publish the archives `pnpm test:release` packed and checked. A dry run unless --publish is given.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const args = process.argv.slice(2);
const publish = args.includes('--publish');
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const repo = dirname(import.meta.dirname);
const { version } = JSON.parse(readFileSync(join(repo, 'packages/compiler/package.json'), 'utf8'));
const directory = join(repo, 'dist', 'release', version);
// A prerelease must not become what `npm install @tactiql/cli` gives.
const tag = option('--tag') ?? (version.includes('-') ? 'next' : 'latest');
assert(
  !version.includes('-') || tag !== 'latest',
  `${version} is a prerelease: publish it under another tag than latest`,
);

assert(
  existsSync(join(directory, 'tactiql-build.json')),
  `There are no archives of ${version}. Run pnpm test:release first`,
);
const { commit } = JSON.parse(readFileSync(join(directory, 'tactiql-build.json'), 'utf8'));
assert(commit, 'The archives were packed from a checkout with changes. Run pnpm test:release in a clean one');
const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
assert.equal(
  commit,
  head,
  `The archives are of ${commit}, and this checkout is at ${head}. Run pnpm test:release again`,
);

const archives = new Map(
  readFileSync(join(directory, 'SHA256SUMS'), 'utf8')
    .trim()
    .split('\n')
    .flatMap((line) => {
      const [sum, file] = line.split(/\s+/);
      assert.equal(
        createHash('sha256')
          .update(readFileSync(join(directory, file)))
          .digest('hex'),
        sum,
        `${file} is not the archive that was checked`,
      );
      // The build record is listed too: checked, and not a package.
      return file.endsWith('.tgz')
        ? [[file.slice('tactiql-'.length, -`-${version}.tgz`.length), join(directory, file)]]
        : [];
    }),
);

// Each package after those it depends on, so that nobody can install one whose dependency is not there yet.
const ordered = [];
const add = (name) => {
  if (ordered.includes(name)) return;
  const { dependencies = {} } = JSON.parse(readFileSync(join(repo, 'packages', name, 'package.json'), 'utf8'));
  for (const dependency of Object.keys(dependencies))
    if (dependency.startsWith('@tactiql/')) add(dependency.slice('@tactiql/'.length));
  assert(archives.has(name), `There is no archive of @tactiql/${name}`);
  ordered.push(name);
};
for (const name of [...archives.keys()].sort()) add(name);

const published = (name) => {
  try {
    return (
      execFileSync('npm', ['view', `@tactiql/${name}@${version}`, 'version'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim() === version
    );
  } catch (error) {
    // Not there yet. Anything else (no network, a registry error) is no answer.
    if (/E404/.test(String(error.stderr))) return false;
    throw error;
  }
};
for (const name of ordered) {
  // A run that stopped halfway goes on where it stopped: a published version cannot be published again.
  if (published(name)) {
    console.log(`@tactiql/${name}@${version} is published already`);
    continue;
  }
  execFileSync(
    'npm',
    ['publish', archives.get(name), '--access', 'public', '--tag', tag, ...(publish ? [] : ['--dry-run'])],
    { stdio: 'inherit' },
  );
}
console.log(
  publish
    ? `Published ${version} under "${tag}" from ${commit}`
    : `Dry run of ${version} under "${tag}" from ${commit}. Add --publish to publish it.`,
);
