/** What the docs tell an app to import from the packages, and the `TACTIQL_*` environment names they mention, exist. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const filesUnder = (dir: string, name: RegExp): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : filesUnder(path, name);
    return name.test(entry.name) ? [path] : [];
  });
const packages = readdirSync(join(repo, 'packages')).map((dir) => join(repo, 'packages', dir));
const docs = [
  join(repo, 'README.md'),
  ...filesUnder(join(repo, 'docs', 'guide'), /\.md$/),
  ...filesUnder(join(repo, 'docs', 'src'), /\.tsx?$/),
  ...packages.map((dir) => join(dir, 'README.md')).filter((path) => existsSync(path)),
  ...filesUnder(join(repo, 'skills'), /\.md$/),
];
const text = docs.map((path) => readFileSync(path, 'utf8')).join('\n');

/** Each `@tactiql/<package>[/<entry>]`, and an entry quoted after one on its line (`'@tactiql/unplugin/rollup', '/webpack'`) as one of that package. */
function specifiers(source: string): Set<string> {
  const found = new Set<string>();
  for (const line of source.split('\n')) {
    let last: string | undefined;
    for (const match of line.matchAll(/@tactiql\/[a-z-]+(?:\/[a-z0-9-]+)*|(['"])(\/[a-z0-9-]+)\1/g)) {
      if (match[2] === undefined) {
        found.add(match[0]);
        last = match[0].split('/').length > 2 ? match[0].split('/').slice(0, 2).join('/') : undefined;
      } else if (last) {
        found.add(`${last}${match[2]}`);
      }
    }
  }
  return found;
}

it("names only the packages' entry points", () => {
  const exported = new Map<string, Set<string>>();
  for (const dir of packages) {
    const json = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
      name: string;
      exports?: Record<string, unknown>;
    };
    exported.set(json.name, new Set(Object.keys(json.exports ?? { '.': true })));
  }
  const named = specifiers(text);
  expect([...named]).toEqual(
    expect.arrayContaining([
      '@tactiql/unplugin/esbuild',
      '@tactiql/unplugin/rollup',
      '@tactiql/unplugin/webpack',
      '@tactiql/unplugin/rspack',
      '@tactiql/unplugin/rolldown',
      '@tactiql/next',
    ]),
  );
  const missing = [...named].filter((specifier) => {
    const [scope, name, ...entry] = specifier.split('/');
    return !exported.get(`${scope}/${name}`)?.has(entry.length ? `./${entry.join('/')}` : '.');
  });
  expect(missing).toEqual([]);
});

it('mentions only the environment names the packages read or set', () => {
  const code = packages
    .flatMap((dir) => (existsSync(join(dir, 'src')) ? filesUnder(join(dir, 'src'), /\.tsx?$/) : []))
    .map((path) =>
      readFileSync(path, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, ''),
    )
    .join('\n');
  const named = new Set(text.match(/\bTACTIQL_[A-Z_]+\b/g));
  expect([...named]).toEqual(expect.arrayContaining(['TACTIQL_MANIFEST', 'TACTIQL_DEBUG']));
  expect([...named].filter((name) => !new RegExp(`\\b${name}\\b`).test(code))).toEqual([]);
});
