#!/usr/bin/env node
// Moves work written under the old name (NoGQL) to the new one (TactiQL).
//
//   node scripts/rename-to-tactiql.mjs
//       Renames the working tree: every tracked file's contents, the lockfile, and the paths
//       that carry the name. Running it again changes nothing.
//
//   node scripts/rename-to-tactiql.mjs --replay [<upstream>]
//       Moves the current branch, written before the rename, on top of the rename commit
//       without conflicts from the rename itself. Each commit since the rename's parent is
//       turned into a patch, the patch is renamed (paths, contents, message), and the patch
//       is applied on the rename commit. Merge commits are skipped. <upstream> defaults to
//       origin/main; the rename commit is found there by its subject. The branch's old head is
//       kept as refs/rename-backup/<branch>. Afterwards, `git rebase <upstream>` as usual.
//       If the branch is not based on the rename's parent yet, run `git rebase <rename>^`
//       first: the script prints that commit.
//
// Links to the GitHub repository keep the name they have in the rename commit,
// JoviDeCroock/NoGQL, so that a replayed patch still applies there. The repository was renamed
// later, to JoviDeCroock/TactiQL: write new links with that name. GitHub redirects the old one.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const RENAME_SUBJECT = 'all: the project is named TactiQL';
const KEEP = /github\.com\/JoviDeCroock\/NoGQL/g;
const OLD = /nogql/i;

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 30 }).trim();
const tryGit = (...args) => {
  try {
    return git(...args);
  } catch {
    return undefined;
  }
};

const swap = (text) =>
  text
    .replace(/NOGQL/g, 'TACTIQL')
    .replace(/NoGQL/g, 'TactiQL')
    .replace(/Nogql/g, 'Tactiql')
    .replace(/nogql/g, 'tactiql');

/** Renames text, keeping links to the GitHub repository as the rename commit has them. */
export function rename(text) {
  const keeps = text.match(KEEP) ?? [];
  return text
    .split(KEEP)
    .map((part, index) => swap(part) + (keeps[index] ?? ''))
    .join('');
}

function renameTree() {
  const root = git('rev-parse', '--show-toplevel');
  process.chdir(root);
  const self = relative(root, fileURLToPath(import.meta.url));
  const files = git('ls-files', '-z')
    .split('\0')
    .filter((file) => file && file !== self);
  let changed = 0;
  for (const file of files) {
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    if (!OLD.test(text)) continue;
    const next = rename(text);
    if (next !== text) {
      writeFileSync(file, next);
      changed++;
    }
  }
  let moved = 0;
  for (const file of files) {
    const to = file.split('/').map(swap).join('/');
    if (to === file) continue;
    mkdirSync(dirname(to), { recursive: true });
    git('mv', file, to);
    moved++;
  }
  console.log(`Renamed the contents of ${changed} files and moved ${moved}.`);
  console.log('Run pnpm install --frozen-lockfile and pnpm build next.');
}

function replay(upstream) {
  if (git('status', '--porcelain', '--untracked-files=no')) {
    console.error('Commit or stash your changes first.');
    process.exit(1);
  }
  const branch = tryGit('symbolic-ref', '--short', 'HEAD');
  if (!branch) {
    console.error('Check out the branch to move first.');
    process.exit(1);
  }
  const renameCommit = git('log', upstream, '--format=%H', '-1', '--fixed-strings', `--grep=${RENAME_SUBJECT}`);
  if (!renameCommit) {
    console.error(`No commit "${RENAME_SUBJECT}" on ${upstream}. Fetch first.`);
    process.exit(1);
  }
  if (tryGit('merge-base', '--is-ancestor', renameCommit, 'HEAD') !== undefined) {
    console.log(`${branch} already contains the rename. Rebase on ${upstream} as usual.`);
    return;
  }
  const parent = git('rev-parse', `${renameCommit}^`);
  if (tryGit('merge-base', '--is-ancestor', parent, 'HEAD') === undefined) {
    console.error(
      `${branch} is not based on the rename's parent yet. Run first:\n\n  git rebase ${parent.slice(0, 12)}\n\nthen run this again.`,
    );
    process.exit(1);
  }
  const commits = git('rev-list', '--reverse', '--no-merges', `${parent}..HEAD`).split('\n').filter(Boolean);
  const head = git('rev-parse', 'HEAD');
  git('update-ref', `refs/rename-backup/${branch}`, head);
  const dir = mkdtempSync(join(tmpdir(), 'rename-to-tactiql-'));
  if (commits.length) git('format-patch', '--binary', '--no-signature', '-o', dir, `${parent}..HEAD`);
  const patches = readdirSync(dir)
    .filter((file) => file.endsWith('.patch'))
    .sort();
  for (const patch of patches) writeFileSync(join(dir, patch), rename(readFileSync(join(dir, patch), 'utf8')));
  git('checkout', '-q', '-B', branch, renameCommit);
  console.log(
    `Replaying ${patches.length} commits of ${branch} on the rename (old head kept as refs/rename-backup/${branch}).`,
  );
  if (patches.length) {
    try {
      execFileSync('git', ['am', '-q', '--keep-cr', ...patches.map((patch) => join(dir, patch))], {
        stdio: ['ignore', 'inherit', 'inherit'],
      });
    } catch {
      console.error(
        '\nA patch did not apply. Resolve it (git am --show-current-patch=diff), git add, then git am --continue;' +
          ` the remaining patches follow. To give up: git am --abort && git reset --hard refs/rename-backup/${branch}`,
      );
      process.exit(1);
    }
  }
  console.log(`Done. Next: git rebase ${upstream}, pnpm install --frozen-lockfile, pnpm build.`);
}

const args = process.argv.slice(2);
if (args[0] === '--replay') replay(args[1] ?? 'origin/main');
else if (args.length === 0) renameTree();
else {
  console.error('Usage: node scripts/rename-to-tactiql.mjs [--replay [<upstream>]]');
  process.exit(2);
}
