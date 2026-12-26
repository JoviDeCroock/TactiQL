// Run by .github/workflows/release.yml: is there a version to stage?
import { appendFileSync } from 'node:fs';
import { publicPackages, releaseState, releaseTag } from './release-archives.mjs';

const states = [];
for (const pkg of publicPackages()) {
  const state = await releaseState(pkg);
  states.push(state);
  console.log(`${releaseTag(pkg)}: ${state}`);
}
// Trusted publishing cannot create a package. Releasing the others would leave them depending on one that is missing.
const first = states.includes('new');
if (first)
  console.log(
    '::warning::npm does not have every package yet. Publish the missing ones by hand (CONTRIBUTING.md, A package npm does not have), then run this workflow again.',
  );
appendFileSync(process.env.GITHUB_OUTPUT, `should-publish=${!first && states.includes('unpublished')}\n`);
