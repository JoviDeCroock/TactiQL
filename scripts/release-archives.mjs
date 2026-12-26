// What the publishing scripts share: the archives `pnpm test:release` checked, and which of them npm has.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const repo = dirname(import.meta.dirname);

/** The public packages, each after those it depends on: nobody can install one whose dependency is not there yet. */
export function publicPackages() {
  const manifests = new Map();
  for (const dir of readdirSync(join(repo, 'packages')).sort()) {
    const file = join(repo, 'packages', dir, 'package.json');
    if (!existsSync(file)) continue;
    const pkg = JSON.parse(readFileSync(file, 'utf8'));
    if (!pkg.private) manifests.set(pkg.name, pkg);
  }
  const ordered = new Map();
  const add = (name) => {
    if (ordered.has(name)) return;
    const pkg = manifests.get(name);
    for (const dependency of Object.keys(pkg.dependencies ?? {})) if (manifests.has(dependency)) add(dependency);
    ordered.set(name, pkg);
  };
  for (const name of manifests.keys()) add(name);
  return [...ordered.values()];
}

/** A prerelease must not become what `npm install @tactiql/cli` gives. */
export const distTag = (version) => (version.includes('-') ? 'next' : 'latest');

/** The path of each package's archive by package name, after checking it is what was tested, from this commit. */
export function checkedArchives(version) {
  const directory = join(repo, 'dist', 'release', version);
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

  const files = new Set();
  for (const line of readFileSync(join(directory, 'SHA256SUMS'), 'utf8').trim().split('\n')) {
    const [sum, file] = line.split(/\s+/);
    assert.equal(
      createHash('sha256')
        .update(readFileSync(join(directory, file)))
        .digest('hex'),
      sum,
      `${file} is not the archive that was checked`,
    );
    files.add(file);
  }
  const archives = new Map(
    publicPackages().map(({ name }) => {
      const file = `${name.slice(1).replace('/', '-')}-${version}.tgz`;
      assert(files.has(file), `There is no archive of ${name}`);
      return [name, join(directory, file)];
    }),
  );
  return { archives, commit };
}

/** `new`: npm does not know the package. `published`: it has this version. `unpublished`: it has only others. */
export async function npmState({ name, version }) {
  const registry = process.env.NPM_CONFIG_REGISTRY ?? 'https://registry.npmjs.org/';
  const response = await fetch(new URL(encodeURIComponent(name), registry), {
    headers: { accept: 'application/vnd.npm.install-v1+json' },
  });
  if (response.status === 404) return 'new';
  assert(response.ok, `npm answered ${response.status} for ${name}`);
  return Object.hasOwn((await response.json()).versions ?? {}, version) ? 'published' : 'unpublished';
}

/** The tag the Release workflow makes when it stages a version, before the owner approves it on npm. */
export const releaseTag = ({ name, version }) => `${name}@${version}`;

/** In CI: as npmState, and `staged` for a version that waits for approval. Staging it again would make a second copy. */
export async function releaseState(pkg) {
  const state = await npmState(pkg);
  if (state !== 'unpublished') return state;
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN } = process.env;
  const response = await fetch(
    `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/git/ref/tags/${encodeURIComponent(releaseTag(pkg))}`,
    {
      headers: { authorization: `Bearer ${GITHUB_TOKEN}` },
    },
  );
  if (response.status === 404) return 'unpublished';
  assert(response.ok, `GitHub answered ${response.status} for the tag ${releaseTag(pkg)}`);
  return 'staged';
}
