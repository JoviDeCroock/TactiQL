// Verify what pnpm put in the archive, including its rewrite of workspace dependencies.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const skills = join(import.meta.dirname, '../skills');

export function verifyPackage(archive, { name, version, packages }) {
  const tar = (...args) => execFileSync('tar', args, { encoding: 'utf8' });
  const files = new Set(
    tar('-tzf', archive)
      .trim()
      .split(/\r?\n/)
      .map((file) => file.replace(/^package\//, '')),
  );
  const pkg = JSON.parse(tar('-xOzf', archive, 'package/package.json'));
  assert.equal(pkg.name, name);
  assert.equal(pkg.version, version);
  const requireFile = (path) => assert(files.has(path.replace(/^\.\//, '')), `${name} is missing ${path}`);
  const exported = (value) => (typeof value === 'string' ? requireFile(value) : Object.values(value).forEach(exported));
  exported(pkg.exports);
  if (pkg.bin) exported(pkg.bin);
  requireFile('README.md');
  requireFile('LICENSE');
  // What `tactiql init --skills` writes into an app.
  if (name === '@tactiql/cli') for (const skill of readdirSync(skills)) requireFile(`skills/${skill}/SKILL.md`);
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
    if (file.startsWith('dist/') && !file.endsWith('/'))
      assert(expected.has(file), `${name} has unexpected build output: ${file}`);
  }
}
