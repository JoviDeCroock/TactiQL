#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(import.meta.url), '..', '..');
const args = process.argv.slice(2);
const list = args.includes('--list');
const base = args.find((arg) => !arg.startsWith('--')) ?? 'origin/main';
/** `--changed=a,b`: these files in place of git's (what the script's own test gives it). */
const given = args.find((arg) => arg.startsWith('--changed='))?.slice('--changed='.length).split(',').filter(Boolean);

/** Always run: the CLI's commands and the config, which any compiler change can move. */
const CONTRACT = ['packages/cli/test/cli.test.ts', 'packages/compiler/test/config.test.ts'];

const git = (...rest) => execFileSync('git', rest, { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
// A deleted file counts too: the tests that read a fixture's module that is gone.
const changed = given ?? [...new Set([...git('diff', '--name-only', '--no-renames', base), ...git('ls-files', '--others', '--exclude-standard')])];
const exists = (file) => existsSync(join(root, file));

/** How tests run: a vitest config, a package's manifest or tsconfig (`pnpm test` type-checks first), the lockfile, the workspace. */
const isSetup = (file) => !/\/test\//.test(file) && /(^|\/)vitest[^/]*\.ts$|^(packages\/[^/]+\/)?package\.json$|^pnpm-(lock|workspace)\.yaml$|^(packages\/[^/]+\/)?tsconfig[^/]*\.json$/.test(file);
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
            if (entry.name !== 'fixtures' && entry.name !== 'node_modules' && entry.name !== '.scratch') walk(join(at, entry.name));
          } else if (entry.name.endsWith('.test.ts')) out.push(relative(root, join(at, entry.name)));
        }
      };
      walk(dir);
    }
  }
  return out;
};

const isModule = (file) => /\.(ts|tsx|mts|js|mjs)$/.test(file) && !file.endsWith('.d.ts');

/**
 * A test's text and that of the test helpers it imports, directly or not: a helper may name the
 * file the test reads (runtime/test/compiled.ts the compiler's app, vite-plugin/test/deps.ts the
 * deps fixture).
 */
const texts = new Map();
function textOf(test) {
  if (texts.has(test)) return texts.get(test);
  const seen = new Set();
  const parts = [];
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = readFileSync(join(root, file), 'utf8');
    parts.push(text);
    for (const [, specifier] of text.matchAll(/(?:from|import\()\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const base = relative(root, join(root, dirname(file), specifier));
      const found = [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(join(root, path)) && isModule(path));
      // A helper of the tests, not a module of the packages (vitest related follows those) or of a fixture.
      if (found && /^(packages|examples)\/[^/]+\/test\//.test(found) && !found.includes('/fixtures/')) visit(found);
    }
  };
  visit(test);
  const text = parts.join('\n');
  texts.set(test, text);
  return text;
}

// Match paths the import graph misses, including names passed to a fixture helper.
function readersOf(file) {
  const named = (names, among = all) => among.filter((test) => names.some((name) => (typeof name === 'string' ? textOf(test).includes(name) : name(textOf(test)))));
  const fixture = /^(packages|examples)\/([^/]+)\/test\/fixtures\/([^/]+)/.exec(file);
  if (fixture) {
    const name = fixture[3];
    return named([`fixtures', '${name}'`, `fixtures/${name}`, (text) => text.includes(`'${name}'`) && text.includes("'fixtures'")]);
  }
  const example = /^examples\/([^/]+)\//.exec(file);
  if (example) return [...new Set([...all.filter((test) => test.startsWith(`examples/${example[1]}/test/`)), ...named([`examples', '${example[1]}'`, `examples/${example[1]}`, 'readdirSync(examples'])])];
  const inTest = /^(packages\/([^/]+)\/test)\/(.+)$/.exec(file);
  if (inTest) {
    const [, dir, pkg, rest] = inTest;
    if (!rest.includes('/')) return isModule(file) ? undefined : named([rest], all.filter((test) => test.startsWith(`${dir}/`)));
    const seg = rest.slice(0, rest.indexOf('/'));
    const own = all.filter((test) => test.startsWith(`${dir}/`));
    const snapshot = seg === '__snapshots__' && /^__snapshots__\/([^/]+)\.snap$/.exec(rest);
    if (snapshot) return own.filter((test) => test === `${dir}/${snapshot[1]}`);
    return [...new Set([...named([`'${seg}'`, `${seg}/`], own), ...named([`'${pkg}', 'test', '${seg}'`, `${pkg}/test/${seg}`])])];
  }
  if (isModule(file) || isSetup(file)) return undefined;
  if (file === 'README.md') return named(["'README.md'"]);
  if (file === 'packages/cli/agents.md') return named(['agents.md', 'agentGuide']);
  if (file.startsWith('packages/cli/topics/')) return named(["'topics'", 'topics/']);
  if (file.startsWith('skills/')) return named(['skills']);
  if (file.startsWith('docs/guide/')) return named(["'docs', 'guide'", 'docs/guide']);
  if (file.startsWith('docs/')) return named(['docs/src', "'docs', 'src'"]);
  return named([file.slice(file.lastIndexOf('/') + 1)]);
}

/**
 * The tests that read a package's source module as text, by its path: a test (or a helper it
 * imports) that joins its own package's `src` directory (`join(here, '..', 'src')`) and names the
 * module (`'analyze.ts'`), as foreignReads.test.ts and soundnessSites.test.ts read the analysis
 * for SOUNDNESS.md's tables. `vitest related` follows imports only, and these import nothing of it.
 */
function pathReadersOf(file) {
  const source = /^packages\/([^/]+)\/src\/(.+)$/.exec(file);
  if (!source || !isModule(file)) return [];
  const [, pkg, rest] = source;
  return all.filter((test) => test.startsWith(`packages/${pkg}/test/`) && /join\([^)]*'\.\.', 'src'\)/.test(textOf(test)) && textOf(test).includes(`'${rest}'`));
}

/**
 * Why a change runs the whole edit matrix, if it does: the build session (`build.ts`), the
 * compiler's dependency code (a change to `compiler.ts` whose lines or functions name it), a
 * plugin's code, or the matrix itself.
 */
const DEPENDENCY_CODE = /\b(dependsOf|dependencyOf|changes|affected|hostFor|analysisUses|linkUses|newUses|writesMember|filesSpelling|reachedFrom|serverChanges|importClosure|unresolvedImports)\b/;
function matrixReason(file) {
  if (file === 'packages/compiler/src/build.ts' || file === 'vitest.matrix.config.ts') return file;
  if (/^packages\/(unplugin|vite-plugin|next)\/src\//.test(file)) return `${file} (a plugin)`;
  if (/^packages\/compiler\/test\/(editMatrix\.ts|[^/]+\.matrix\.ts)$/.test(file)) return `${file} (the matrix)`;
  if (file === 'packages/compiler/src/compiler.ts' && DEPENDENCY_CODE.test(git('diff', '-U0', base, '--', file).join('\n'))) return `${file} (its dependency code)`;
  return undefined;
}
const matrixReasons = changed.map(matrixReason).filter(Boolean);

const reasons = new Map();
const add = (test, why) => {
  if (!reasons.has(test)) reasons.set(test, why);
};
const all = testFiles();

if (args.includes('--audit')) {
  // Every file of the repository a change to which would run no test: read by none, or by a
  // test through a path the rules above cannot see. Each is worth a look.
  const unread = git('ls-files').filter((file) => !isTest(file) && !file.startsWith('scripts/') && !isSetup(file) && readersOf(file)?.length === 0);
  for (const file of unread) console.log(file);
  console.log(`${unread.length} file(s) no test reads by a name the rules know.`);
  process.exit(0);
}

for (const test of CONTRACT) add(test, 'contract');
const sources = [];
// A change to how tests run concerns every test: no subset stands for it.
const setup = changed.filter(isSetup);
const unread = [];
for (const file of changed) {
  if (file === 'scripts/install.mjs') add('packages/cli/test/install.test.ts', 'runs the source installer');
  if (file === 'scripts/test-changed.mjs') add('packages/cli/test/test-changed.test.ts', 'runs this script');
  if (setup.includes(file) || file.startsWith('scripts/')) continue;
  if (isTest(file)) {
    if (exists(file)) add(file, 'changed');
    continue;
  }
  for (const test of pathReadersOf(file)) add(test, `reads ${file} by its path`);
  const readers = readersOf(file);
  // The README and the guide link to headings and files across the repository.
  if (file.endsWith('.md') || file.startsWith('skills/')) add('packages/cli/test/guide-links.test.ts', `links to ${file}`);
  // A helper module of the tests is both imported and, through textOf, read.
  if (isModule(file) && exists(file) && (!readers || /\/test\/[^/]+$/.test(file))) sources.push(file);
  if (!readers) continue;
  if (!readers.length) unread.push(file);
  for (const test of readers) add(test, `reads ${file}`);
}

console.log(`Changed ${given ? '(--changed)' : `since ${base}`}: ${changed.length} file(s), ${sources.length} source module(s).`);
if (setup.length) console.log(`  ${setup.join(', ')} changed: that concerns every test, run pnpm test.`);
for (const [test, why] of reasons) console.log(`  ${test}  (${why})`);
if (sources.length) console.log(`  and the tests importing: ${sources.join(', ')}`);
if (unread.length) console.log(`  read by no test: ${unread.join(', ')}`);
if (matrixReasons.length) console.log(`  and the edit matrix (pnpm test:matrix, hours: run it alone on a quiet machine; not run here), for: ${matrixReasons.join(', ')}`);
if (list) process.exit(0);

const run = (command, rest) => spawnSync(command, rest, { cwd: root, stdio: 'inherit' }).status ?? 1;
const build = run('pnpm', ['build']);
if (build !== 0) process.exit(build);

// Vitest includes test files passed to related. A contract test may also import a changed module.
const tests = [...reasons.keys()];
process.exit(run('pnpm', ['exec', 'vitest', ...(sources.length ? ['related', '--run', ...sources] : ['run']), ...tests]));
