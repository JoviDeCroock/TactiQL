// Run via pnpm pack:release. Inspect what a consumer gets, including pnpm's rewrite of workspace:*.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const repo = dirname(import.meta.dirname);
const packages = new Map();
for (const dir of readdirSync(join(repo, 'packages'), { withFileTypes: true })) {
  if (!dir.isDirectory()) continue;
  const pkg = JSON.parse(readFileSync(join(repo, 'packages', dir.name, 'package.json'), 'utf8'));
  if (pkg.private) continue;
  assert.equal(pkg.name, '@tactiql/' + dir.name, 'Unexpected public package in packages/' + dir.name);
  packages.set(pkg.name, pkg);
}
const version = packages.get('@tactiql/compiler').version;
assert.match(version, /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/, 'Invalid package version');
assert.notEqual(version, '0.0.0', 'Choose a release version for the public packages');
for (const pkg of packages.values()) assert.equal(pkg.version, version, `Version mismatch in ${pkg.name}`);

// npm_execpath can be either a JavaScript entry point or pnpm's standalone executable.
const pnpm = process.env.npm_execpath || 'pnpm';
const output = resolve(repo, 'dist', 'release', version);
mkdirSync(dirname(output), { recursive: true });
const staging = mkdtempSync(join(dirname(output), '.pack-'));

// Two source builds may share a version. Only name a commit when this
// checkout is clean before and after packing. Source archives have no Git data.
function cleanCommit() {
  if (!existsSync(join(repo, '.git'))) return null;
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    const commit = git('rev-parse', '--verify', 'HEAD');
    return git('status', '--porcelain', '--untracked-files=normal') ? null : commit;
  } catch {
    return null;
  }
}

function verify(name, archive) {
  const tar = (...args) => execFileSync('tar', args, { encoding: 'utf8' });
  const files = new Set(tar('-tzf', archive).trim().split(/\r?\n/).map(file => file.replace(/^package\//, '')));
  const pkg = JSON.parse(tar('-xOzf', archive, 'package/package.json'));
  assert.equal(pkg.name, name);
  assert.equal(pkg.version, version);
  const requireFile = path => assert(files.has(path.replace(/^\.\//, '')), `${name} is missing ${path}`);
  const exported = value => typeof value === 'string' ? requireFile(value) : Object.values(value).forEach(exported);
  exported(pkg.exports);
  if (pkg.bin) exported(pkg.bin);
  requireFile('README.md');
  requireFile('LICENSE');
  for (const [dependency, range] of Object.entries({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
    assert(!/^(workspace|link|file):/.test(range), `${name} has a local dependency on ${dependency}`);
    if (dependency.startsWith('@tactiql/')) {
      assert(packages.has(dependency), `${name} depends on an unpackaged ${dependency}`);
      assert.equal(range, version, `${name} depends on ${dependency}@${range}`);
    }
  }
  // Even a forced build leaves output from deleted sources. Check both
  // directions so an old declaration or map cannot travel with the release.
  const expected = new Set();
  for (const file of files) {
    if (file.startsWith('src/') && file.endsWith('.ts') && !file.endsWith('.d.ts')) {
      const stem = 'dist/' + file.slice(4, -3);
      for (const extension of ['.js', '.js.map', '.d.ts', '.d.ts.map']) {
        requireFile(stem + extension);
        expected.add(stem + extension);
      }
    }
  }
  for (const file of files) {
    if (file.startsWith('dist/') && !file.endsWith('/')) assert(expected.has(file), `${name} has unexpected build output: ${file}`);
  }
}

try {
  const before = cleanCommit();
  const args = ['--silent', '--filter', '@tactiql/*', 'pack', '--out', join(staging, '%s.tgz')];
  const js = /\.[cm]?js$/.test(pnpm);
  execFileSync(js ? process.execPath : pnpm, js ? [pnpm, ...args] : args, { cwd: repo, stdio: 'inherit' });
  const sums = [];
  for (const name of [...packages.keys()].sort()) {
    const stem = name.slice(1).replace('/', '-');
    const archive = join(staging, stem + '.tgz');
    verify(name, archive);
    const file = stem + '-' + version + '.tgz';
    const bytes = readFileSync(archive);
    sums.push(createHash('sha256').update(bytes).digest('hex') + '  ' + file);
    renameSync(archive, join(staging, file));
    console.log(`Verified ${file} (${bytes.length} bytes)`);
  }
  const commit = before && before === cleanCommit() ? before : null;
  const pnpmVersion = execFileSync(js ? process.execPath : pnpm, js ? [pnpm, '--version'] : ['--version'], { cwd: repo, encoding: 'utf8' }).trim();
  const info = JSON.stringify({ version, commit, node: process.version, pnpm: pnpmVersion }, null, 2) + '\n';
  writeFileSync(join(staging, 'tactiql-build.json'), info);
  sums.push(createHash('sha256').update(info).digest('hex') + '  tactiql-build.json');
  writeFileSync(join(staging, 'SHA256SUMS'), sums.join('\n') + '\n');
  // A local rebuild of the same version replaces only the files this command owns.
  // Keep the previous set intact until all archives and checksums are ready.
  const previous = staging + '-previous';
  if (existsSync(output)) {
    assert(lstatSync(output).isDirectory(), `Expected a release directory at ${output}`);
    const produced = new Set(readdirSync(staging));
    for (const entry of readdirSync(output, { withFileTypes: true })) {
      assert(entry.isFile() && produced.has(entry.name), `Refusing to replace unrelated file ${join(output, entry.name)}`);
    }
    renameSync(output, previous);
  }
  try {
    renameSync(staging, output);
  } catch (error) {
    if (existsSync(previous)) renameSync(previous, output);
    throw error;
  }
  if (existsSync(previous)) rmSync(previous, { recursive: true });
  console.log(`Release files in ${output}`);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
