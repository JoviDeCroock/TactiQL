#!/usr/bin/env node
// Publish the archives `pnpm test:release` packed and checked. A dry run unless --publish is given.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { checkedArchives, distTag, npmState, publicPackages } from './release-archives.mjs';

const args = process.argv.slice(2);
const publish = args.includes('--publish');
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const packages = publicPackages();
const { version } = packages[0];
// A prerelease must not become what `npm install @tactiql/cli` gives.
const tag = option('--tag') ?? distTag(version);
assert(
  !version.includes('-') || tag !== 'latest',
  `${version} is a prerelease: publish it under another tag than latest`,
);

const { archives, commit } = checkedArchives(version);
for (const pkg of packages) {
  // A run that stopped halfway goes on where it stopped: a published version cannot be published again.
  if ((await npmState(pkg)) === 'published') {
    console.log(`${pkg.name}@${version} is published already`);
    continue;
  }
  execFileSync(
    'npm',
    ['publish', archives.get(pkg.name), '--access', 'public', '--tag', tag, ...(publish ? [] : ['--dry-run'])],
    { stdio: 'inherit' },
  );
}
console.log(
  publish
    ? `Published ${version} under "${tag}" from ${commit}`
    : `Dry run of ${version} under "${tag}" from ${commit}. Add --publish to publish it.`,
);
