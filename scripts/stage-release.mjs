// Run by .github/workflows/release.yml after pnpm test:release, through changesets/action. It uploads the
// archives that were checked to npm's staging area. They are installable once the owner approves them.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { checkedArchives, distTag, publicPackages, releaseState, releaseTag, repo } from './release-archives.mjs';

const packages = publicPackages();
const { archives } = checkedArchives(packages[0].version);
let staged = 0;
const say = (text) => {
  process.stdout.write(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
};
for (const pkg of packages) {
  const tag = releaseTag(pkg);
  const state = await releaseState(pkg);
  if (state !== 'unpublished') {
    console.log(`Skipping ${tag}: ${state}`);
    continue;
  }
  // npm refuses provenance from a private repository.
  const provenance = process.env.REPOSITORY_VISIBILITY === 'public' ? ['--provenance'] : [];
  const args = [
    'stage',
    'publish',
    archives.get(pkg.name),
    '--access',
    'public',
    '--tag',
    distTag(pkg.version),
    '--no-git-checks',
    '--json',
    ...provenance,
  ];
  const { status, stdout } = spawnSync('pnpm', args, {
    cwd: repo,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  process.stdout.write(stdout ?? '');
  if (status !== 0) process.exit(status || 1);
  // Said for each one at once: a run that fails halfway still says what it staged.
  const id = /"stageId"\s*:\s*"([^"]+)"/.exec(stdout)?.[1] ?? '<its id in npm stage list>';
  say(
    `${staged++ ? '' : 'Staged, not published yet. Approve in this order:\n\n'}    npm stage approve ${id}  # ${tag}\n`,
  );
  // The action pushes this tag and writes the GitHub release, also when a later package fails.
  execFileSync('git', ['tag', tag, '-m', tag], { cwd: repo });
  appendFileSync(process.env.CHANGESETS_OUTPUT, JSON.stringify({ type: 'git-tag', tag, packageName: pkg.name }) + '\n');
}
