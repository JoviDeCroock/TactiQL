#!/usr/bin/env node
/**
 * Runs the tests a change can break, instead of the whole suite: `pnpm test:changed [base]`
 * (base: `origin/main`). It builds first (tests of the CLI, the plugins and the examples run
 * the built packages), then runs, with the root config:
 *
 * - the test files changed since the base (committed, staged, unstaged or new);
 * - the tests that import a changed source module, directly or not (`vitest related`);
 * - the tests that read a changed file by path, which no import shows (`readersOf` below):
 *   a fixture project, a project under a test directory, an example, the README, the guide
 *   (docs/guide), the agents' guide and topics, the docs; also where the test builds the path at run time from a name
 *   it hands a helper or a loop, or reaches it through a helper of its own;
 * - the contract tests, always: the CLI's commands and the config, which a change anywhere in
 *   the compiler can move (the snippets of the README, the guide and the agents' guide are
 *   compiled by snippets.test, which runs when one of them changes);
 * - the link check of the README and the guide, when any markdown file or skill changes: a
 *   heading or a file they link to may have moved.
 *
 * - the whole edit matrix (`pnpm test:matrix`), named but not run, when the build session, the
 *   compiler's dependency code or a plugin changed (`matrixReasons` below): it takes hours and
 *   runs alone on a quiet machine.
 *
 * A change to how tests run (a vitest config, a package's manifest or tsconfig, the lockfile)
 * concerns every test: it says so, and `pnpm test` is the run for it. A changed file no test
 * reads it names too. `--audit` lists every file of the repository a change to which would run
 * no test (today: the skills, the docs site's own files, .gitignore), so a test that reaches a
 * file some new way shows there. Before a merge run the whole suite (`pnpm test`), and the Next
 * e2e (`pnpm --filter nogql-example-next test:e2e`) when packages/next, the runtime's
 * hydration or server modules, the plugins or examples/next changed.
 *
 * `--list` prints what it would run, and why, without running it.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(import.meta.url), '..', '..');
const args = process.argv.slice(2);
const list = args.includes('--list');
const base = args.find((arg) => !arg.startsWith('--')) ?? 'origin/main';

/** Always run: the CLI's commands and the config, which any compiler change can move. */
const CONTRACT = ['packages/cli/test/cli.test.ts', 'packages/compiler/test/config.test.ts'];

const git = (...rest) => execFileSync('git', rest, { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
// A deleted file counts too: the tests that read a fixture's module that is gone.
const changed = [...new Set([...git('diff', '--name-only', '--no-renames', base), ...git('ls-files', '--others', '--exclude-standard')])];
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
            if (entry.name !== 'fixtures' && entry.name !== 'node_modules') walk(join(at, entry.name));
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

/**
 * The tests that read `file` by path, which no import shows, or undefined for a source module of
 * the packages (`vitest related` finds the tests importing it) and a change to how tests run.
 * A test reads a file by path when its text (with its helpers', `textOf`) names:
 *
 * - a fixture project (`<package>/test/fixtures/<name>/`): `fixtures/<name>`, `'fixtures',
 *   '<name>'`, or `'<name>'` in a test that also joins `'fixtures'`: a name handed to a helper
 *   or a loop (notes-hold.test's `['guards-qa', backend]`, fixes.test's `fixIn('soundness', …)`);
 * - any other directory under a package's or an example's test directory (`<seg>/`):
 *   `'<seg>'` or `<seg>/` in a test of that directory, `'<package>', 'test', '<seg>'` in any
 *   (the plugins share unplugin/test/fixture and vite-plugin/test/vitest-fixture); a snapshot
 *   file, the test it is of;
 * - an example: the example's own tests, and a test naming `examples/<name>` or walking every
 *   example (`readdirSync(examples)`: examples.test, fields, fixtures, scope, test-modules and
 *   the todos example's fixtures.test);
 * - the README, the guide (docs/guide), the agents' guide and its topics, the skills, the docs
 *   site: their names;
 * - anything else: its file name.
 */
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
  if (setup.includes(file) || file.startsWith('scripts/')) continue;
  if (isTest(file)) {
    if (exists(file)) add(file, 'changed');
    continue;
  }
  const readers = readersOf(file);
  // The README and the guide link to headings and files across the repository.
  if (file.endsWith('.md') || file.startsWith('skills/')) add('packages/cli/test/guide-links.test.ts', `links to ${file}`);
  // A helper module of the tests is both imported and, through textOf, read.
  if (isModule(file) && exists(file) && (!readers || /\/test\/[^/]+$/.test(file))) sources.push(file);
  if (!readers) continue;
  if (!readers.length) unread.push(file);
  for (const test of readers) add(test, `reads ${file}`);
}

console.log(`Changed since ${base}: ${changed.length} file(s), ${sources.length} source module(s).`);
if (setup.length) console.log(`  ${setup.join(', ')} changed: that concerns every test, run pnpm test.`);
for (const [test, why] of reasons) console.log(`  ${test}  (${why})`);
if (sources.length) console.log(`  and the tests importing: ${sources.join(', ')}`);
if (unread.length) console.log(`  read by no test: ${unread.join(', ')}`);
if (matrixReasons.length) console.log(`  and the edit matrix (pnpm test:matrix, hours: run it alone on a quiet machine; not run here), for: ${matrixReasons.join(', ')}`);
if (list) process.exit(0);

const run = (command, rest) => spawnSync(command, rest, { cwd: root, stdio: 'inherit' }).status ?? 1;
let status = run('pnpm', ['build']);
if (status === 0 && reasons.size) status = run('pnpm', ['exec', 'vitest', 'run', ...reasons.keys()]);
if (status === 0 && sources.length) status = run('pnpm', ['exec', 'vitest', 'related', '--run', '--passWithNoTests', ...sources]);
process.exit(status);
