#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(import.meta.url), '..', '..');
const args = process.argv.slice(2);
const list = args.includes('--list');
const base = args.find((arg) => !arg.startsWith('--')) ?? 'origin/main';
/** `--changed=a,b`: these files in place of git's (what the script's own test gives it). */
const given = args
  .find((arg) => arg.startsWith('--changed='))
  ?.slice('--changed='.length)
  .split(',')
  .filter(Boolean);

/** Always run: the CLI's commands and the config, which any compiler change can move. */
const CONTRACT = [
  ...['agents', 'cli', 'project-setup', 'transform'].map((name) => `packages/cli/test/${name}.test.ts`),
  'packages/compiler/test/config.test.ts',
];

const git = (...rest) => execFileSync('git', rest, { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
// A deleted file counts too: the tests that read a fixture's module that is gone.
const changed = given ?? [
  ...new Set([
    ...git('diff', '--name-only', '--no-renames', base),
    ...git('ls-files', '--others', '--exclude-standard'),
  ]),
];
const exists = (file) => existsSync(join(root, file));

/**
 * A package's or an example's own vitest config (`examples/next/vitest.unit.config.ts`): the
 * root run (`vitest.config.ts`) does not use it, a test of its directory runs it, or a run of
 * the package alone. It concerns the tests it includes (see `ownConfigTests`), not every test.
 */
const isOwnConfig = (file) => /^(packages|examples)\/[^/]+\/vitest[^/]*\.ts$/.test(file);
/** How tests run: the root vitest configs and vitest.shared.ts, a package's manifest or tsconfig (`pnpm test` type-checks first), the lockfile, the workspace. */
const isSetup = (file) =>
  !/\/test\//.test(file) &&
  !isOwnConfig(file) &&
  /(^|\/)vitest[^/]*\.ts$|^(packages\/[^/]+\/)?package\.json$|^pnpm-(lock|workspace)\.yaml$|^(packages\/[^/]+\/)?tsconfig[^/]*\.json$/.test(
    file,
  );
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
            if (entry.name !== 'fixtures' && entry.name !== 'node_modules' && entry.name !== '.scratch')
              walk(join(at, entry.name));
          } else if (entry.name.endsWith('.test.ts')) out.push(relative(root, join(at, entry.name)));
        }
      };
      walk(dir);
    }
  }
  return out;
};

/**
 * The patterns an own config includes (`test: { include: [...] }`), and the tests of the root run
 * under the directory each starts with: `test/**\/*.test.tsx` of an example names its
 * test/*.test.ts (which run Vitest with the config), `e2e/**\/*.test.ts` names none (its tests run
 * with that config alone). Without an include it reads Vitest's default: every test of its directory.
 */
function ownConfigTests(file) {
  const dir = dirname(file);
  const text = exists(file) ? readFileSync(join(root, file), 'utf8') : '';
  const listed = /\binclude:\s*\[([^\]]*)\]/.exec(text)?.[1];
  const patterns = listed ? [...listed.matchAll(/['"]([^'"]+)['"]/g)].map(([, pattern]) => pattern) : ['**/*.test.ts'];
  const starts = patterns.map((pattern) =>
    pattern
      .split('/')
      .filter((part, index, parts) => !/[*?{[]/.test(part) && index < parts.length - 1)
      .join('/'),
  );
  const tests = testFiles().filter((test) =>
    starts.some((start) => test.startsWith(`${start ? `${dir}/${start}` : dir}/`)),
  );
  return { patterns, tests };
}

const isModule = (file) => /\.(ts|tsx|mts|js|mjs)$/.test(file) && !file.endsWith('.d.ts');

/**
 * A test's text and that of the test helpers it imports, directly or not: a helper may name the
 * file the test reads (runtime/test/compiled.ts the compiler's app, vite-plugin/test/deps.ts the
 * deps fixture).
 */
const texts = new Map();
/** The test and the helpers it imports, directly or not. */
const helpers = new Map();
function textOf(test) {
  if (texts.has(test)) return texts.get(test);
  const seen = new Set();
  helpers.set(test, seen);
  const parts = [];
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = readFileSync(join(root, file), 'utf8');
    parts.push(text);
    for (const [, specifier] of text.matchAll(/(?:from|import\()\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const base = relative(root, join(root, dirname(file), specifier));
      const found = [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find(
        (path) => existsSync(join(root, path)) && isModule(path),
      );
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
  const named = (names, among = all) =>
    among.filter((test) =>
      names.some((name) => (typeof name === 'string' ? textOf(test).includes(name) : name(textOf(test)))),
    );
  const fixture = /^(packages|examples)\/([^/]+)\/test\/fixtures\/([^/]+)/.exec(file);
  if (fixture) {
    // Its project, and those whose tsconfig.json takes the file from it (`"../app/src/runtime.d.ts"`).
    const dir = file.slice(0, file.indexOf('/fixtures/') + '/fixtures/'.length);
    const taken = `"../${file.slice(dir.length)}"`;
    const takes = (name) => {
      const config = `${dir}${name}/tsconfig.json`;
      return exists(config) && readFileSync(join(root, config), 'utf8').includes(taken);
    };
    return named(
      [fixture[3], ...(exists(dir) ? readdirSync(join(root, dir)).filter(takes) : [])].flatMap((name) => [
        `fixtures', '${name}'`,
        `fixtures/${name}`,
        (text) => text.includes(`'${name}'`) && text.includes("'fixtures'"),
      ]),
    );
  }
  const example = /^examples\/([^/]+)\//.exec(file);
  if (example)
    return [
      ...new Set([
        ...all.filter((test) => test.startsWith(`examples/${example[1]}/test/`)),
        ...named([`examples', '${example[1]}'`, `examples/${example[1]}`, 'readdirSync(examples', "inside('examples'"]),
      ]),
    ];
  const inTest = /^(packages\/([^/]+)\/test)\/(.+)$/.exec(file);
  if (inTest) {
    const [, dir, pkg, rest] = inTest;
    if (!rest.includes('/'))
      return isModule(file)
        ? undefined
        : named(
            [rest],
            all.filter((test) => test.startsWith(`${dir}/`)),
          );
    const seg = rest.slice(0, rest.indexOf('/'));
    const own = all.filter((test) => test.startsWith(`${dir}/`));
    const snapshot = seg === '__snapshots__' && /^__snapshots__\/([^/]+)\.snap$/.exec(rest);
    if (snapshot) return own.filter((test) => test === `${dir}/${snapshot[1]}`);
    return [
      ...new Set([
        ...named([`'${seg}'`, `${seg}/`], own),
        ...named([`'${pkg}', 'test', '${seg}'`, `${pkg}/test/${seg}`]),
      ]),
    ];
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
 * module (`'compiler/analyses.ts'`), the top of its class chain (`chainOf('analysis/module/...')`: every
 * module of that folder), takes the analysis's files (`analysisFiles()`), or lists every module (`readdirSync(src, { recursive: true })`), as
 * foreignReads.test.ts and soundnessSites.test.ts read the analysis for SOUNDNESS.md's tables.
 * `vitest related` follows imports only, and these import nothing of it.
 */
function pathReadersOf(file) {
  const source = /^packages\/([^/]+)\/src\/(.+)$/.exec(file);
  if (!source || !isModule(file)) return [];
  const [, pkg, rest] = source;
  return all.filter(
    (test) =>
      test.startsWith(`packages/${pkg}/test/`) &&
      /join\([^)]*'\.\.', 'src'\)/.test(textOf(test)) &&
      (textOf(test).includes(`'${rest}'`) ||
        (rest.includes('/') && textOf(test).includes(`chainOf('${rest.split('/')[0]}/`)) ||
        (rest.startsWith('analysis/') && textOf(test).includes('analysisFiles(')) ||
        textOf(test).includes('readdirSync(src, { recursive: true }')),
  );
}

/**
 * The modules a package's build is made of, as a test that runs the build reaches them: its
 * entries (each `exports` target and `bin`, from `dist` back to `src`) and what they import,
 * transitively, through other packages of the workspace too (`@tactiql/compiler`). Imports are
 * read from the head of each module, where they stand: an `import` in a template literal further
 * down (the code `tactiql init` writes) is text, not one.
 */
const builds = new Map();
function buildOf(pkg) {
  if (builds.has(pkg)) return builds.get(pkg);
  const modules = new Set();
  builds.set(pkg, modules);
  const visit = (file) => {
    if (!file || modules.has(file)) return;
    modules.add(file);
    for (const specifier of headImports(readFileSync(join(root, file), 'utf8'))) {
      const workspace = /^@tactiql\/([^/]+)(\/.+)?$/.exec(specifier);
      if (workspace) {
        if (exists(`packages/${workspace[1]}/package.json`))
          for (const entry of entriesOf(workspace[1], workspace[2] ? `.${workspace[2]}` : '.')) visit(entry);
      } else if (specifier.startsWith('.')) visit(sourceAt(relative(root, join(root, dirname(file), specifier))));
    }
  };
  for (const entry of entriesOf(pkg)) visit(entry);
  return modules;
}

/** A package's entry modules in `src`: those of one export (`.`, `./react`), or of every export and bin. */
function entriesOf(pkg, only) {
  const manifest = JSON.parse(readFileSync(join(root, 'packages', pkg, 'package.json'), 'utf8'));
  const targets = [];
  const collect = (value) =>
    typeof value === 'string'
      ? targets.push(value)
      : value && typeof value === 'object' && Object.values(value).forEach(collect);
  for (const [path, value] of Object.entries(manifest.exports ?? {}))
    if (only === undefined || path === only) collect(value);
  if (only === undefined) collect(manifest.bin);
  const entries = new Set();
  for (const target of targets) {
    const file = `packages/${pkg}/${target.replace(/^\.\//, '')}`;
    if (file.startsWith(`packages/${pkg}/bin/`)) {
      entries.add(file);
      for (const specifier of headImports(readFileSync(join(root, file), 'utf8')))
        if (specifier.startsWith('.')) entries.add(sourceAt(relative(root, join(root, dirname(file), specifier))));
    } else entries.add(sourceAt(file.replace(`packages/${pkg}/dist/`, `packages/${pkg}/src/`)));
  }
  return [...entries].filter(Boolean);
}

/** The source module a path names: `x.js` of `dist` or `src` as `x.ts`/`x.tsx`, a directory as its index. */
function sourceAt(path) {
  const bare = path.replace(/\.d\.ts$|\.(js|mjs|ts|tsx)$/, '');
  return [path, `${bare}.ts`, `${bare}.tsx`, `${bare}.mjs`, `${bare}.js`, join(bare, 'index.ts')].find(
    (candidate) => !candidate.endsWith('.d.ts') && isModule(candidate) && exists(candidate),
  );
}

/** The specifiers of the `import` and `export ... from` statements a module starts with (comments between them). */
function headImports(text) {
  const out = [];
  let at = 0;
  for (;;) {
    const rest = text.slice(at);
    const space = /^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|#![^\n]*)*/.exec(rest)[0].length;
    at += space;
    if (!/^(import|export)\b/.test(text.slice(at))) break;
    const end = text.indexOf(';', at);
    const statement = text.slice(at, end < 0 ? undefined : end);
    const specifier =
      /\bfrom\s*['"]([^'"]+)['"]\s*$/.exec(statement)?.[1] ?? /^import\s*['"]([^'"]+)['"]/.exec(statement)?.[1];
    if (!specifier) break;
    out.push(specifier);
    at = end < 0 ? text.length : end + 1;
  }
  return out;
}

/**
 * The packages a test runs as built (their `dist`), which `vitest related` cannot follow back to
 * their sources, each with how: it runs the CLI's `bin/tactiql.js` (spawned, or an app's installed
 * copy), imports its own package's `../dist/`, copies a package's `dist` into a project, names
 * `@tactiql/<name>` (an import, or the code of a project it writes and builds), or is a test of an
 * example, whose code and bundler config load the packages it depends on.
 */
function builtFor(test) {
  const text = textOf(test);
  const out = new Map();
  const reach = (pkg, how) => exists(`packages/${pkg}/package.json`) && !out.has(pkg) && !!out.set(pkg, how);
  if (/bin\/tactiql\.js|'bin', 'tactiql\.js'/.test(text)) reach('cli', 'runs bin/tactiql.js');
  const own = /^packages\/([^/]+)\/test\//.exec(test)?.[1];
  if (own && /['"]\.\.\/dist\//.test(text)) reach(own, `imports ../dist`);
  for (const [, pkg] of text.matchAll(/'\.\.', '([\w-]+)'\)/g))
    if (text.includes("'dist'"))
      reach(pkg, `copies packages/${pkg}/dist, compiles against packages/${pkg}'s built declarations`);
  for (const file of helpers.get(test)) {
    for (const specifier of headImports(readFileSync(join(root, file), 'utf8'))) {
      const pkg = /^@tactiql\/([^/]+)/.exec(specifier)?.[1];
      if (pkg) reach(pkg, `imports @tactiql/${pkg}`);
    }
  }
  const example = /^examples\/([^/]+)\/test\//.exec(test)?.[1];
  if (example) {
    // Its app, configs and scripts (`tactiql codegen`) load what the example depends on.
    const manifest = JSON.parse(readFileSync(join(root, 'examples', example, 'package.json'), 'utf8'));
    for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
      const pkg = /^@tactiql\/([^/]+)$/.exec(name)?.[1];
      if (pkg) reach(pkg, `a test of examples/${example}, which depends on ${name}`);
    }
  }
  // A project of the test directory with a bundler's config (vitest-fixture, deps-fixture): the test runs it.
  if (own) {
    for (const project of projectsOf(own)) {
      const name = project.slice(project.lastIndexOf('/') + 1);
      if (!text.includes(`'${name}'`) && !text.includes(`${name}/`)) continue;
      for (const [pkg, file] of loadsOf(project)) reach(pkg, `runs ${project}, whose ${file} imports @tactiql/${pkg}`);
    }
  }
  // Fail safe: a package named any other way (in a string, a template, a spawn's argument, a config
  // the test names) is one the test may run as built, by a way the rules above do not follow.
  const names = [...text.matchAll(/@tactiql\/([\w-]+)|\bpackages\/([\w-]+)|'\.\.', '([\w-]+)'/g)].map(
    (match) => match[1] ?? match[2] ?? match[3],
  );
  for (const pkg of names)
    if (reach(pkg, `names ${pkg} in a way the script does not follow`))
      unfollowed.set(test, [...(unfollowed.get(test) ?? []), pkg]);
  return out;
}

/** The tests that name a package in a way `builtFor` does not follow, with the packages (`--list`'s summary, `--unfollowed`). */
const unfollowed = new Map();

/** The directories of a package's tests (`test/<name>`, `test/fixtures/<name>`) with a vite, vitest or next config. */
function projectsOf(pkg) {
  const dirs = [];
  const look = (dir) => {
    if (!existsSync(join(root, dir))) return;
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const path = `${dir}/${entry.name}`;
      if (readdirSync(join(root, path)).some((file) => /^(vite|vitest|next)\.config\.[cm]?[jt]s$/.test(file)))
        dirs.push(path);
    }
  };
  look(`packages/${pkg}/test`);
  look(`packages/${pkg}/test/fixtures`);
  return dirs;
}

/** The packages a project's own modules and configs import (its app, its vite or vitest config), each with one module that does. */
const projects = new Map();
function loadsOf(project) {
  if (projects.has(project)) return projects.get(project);
  const loads = new Map();
  projects.set(project, loads);
  const walk = (dir) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!['node_modules', 'dist', 'test', '.next', 'out'].includes(entry.name) && !entry.name.startsWith('.'))
          walk(path);
      } else if (isModule(path)) {
        for (const specifier of headImports(readFileSync(join(root, path), 'utf8'))) {
          const pkg = /^@tactiql\/([^/]+)/.exec(specifier)?.[1];
          if (pkg && !loads.has(pkg)) loads.set(pkg, path.slice(project.length + 1));
        }
      }
    }
  };
  walk(project);
  return loads;
}

/** The tests that run a build a changed source module is part of, with how they run it. */
function buildRunnersOf(file) {
  if (!/^packages\/[^/]+\/(src|bin)\//.test(file) || !isModule(file)) return [];
  const out = [];
  for (const test of all) {
    for (const [pkg, how] of builtFor(test)) {
      if (buildOf(pkg).has(file)) {
        out.push([test, `${how}: built from ${file}`]);
        break;
      }
    }
  }
  return out;
}

/**
 * Why a change runs the whole edit matrix, if it does: the build session (`build.ts`, `build/`), the
 * compiler's dependency code (a change to a file of `compiler/` whose lines or functions name it), a
 * plugin's code, or the matrix itself.
 */
const DEPENDENCY_CODE =
  /\b(dependsOf|dependencyOf|changes|affected|hostFor|analysisUses|linkUses|newUses|writesMember|filesSpelling|reachedFrom|serverChanges|importClosure|unresolvedImports)\b/;
function matrixReason(file) {
  if (/^packages\/compiler\/src\/build(?:\.ts|\/)/.test(file) || file === 'vitest.matrix.config.ts') return file;
  if (/^packages\/(unplugin|vite-plugin|next)\/src\//.test(file)) return `${file} (a plugin)`;
  if (/^packages\/compiler\/test\/(editMatrix(?:Test)?\.ts|[^/]+\.matrix\.ts)$/.test(file))
    return `${file} (the matrix)`;
  if (
    /^packages\/compiler\/src\/compiler\//.test(file) &&
    DEPENDENCY_CODE.test(git('diff', '-U0', base, '--', file).join('\n'))
  )
    return `${file} (its dependency code)`;
  return undefined;
}
const matrixReasons = changed.map(matrixReason).filter(Boolean);
// `--matrix`: these alone, one per line. `pnpm test:matrix:ci` asks it.
if (args.includes('--matrix')) {
  // Not console.log: process.exit() drops what the reader of a pipe has not taken yet.
  writeSync(1, matrixReasons.map((reason) => `${reason}\n`).join(''));
  process.exit();
}

const reasons = new Map();
const add = (test, why) => {
  if (!reasons.has(test)) reasons.set(test, why);
};
const all = testFiles();

if (args.includes('--audit')) {
  // Every file of the repository a change to which would run no test: read by none, or by a
  // test through a path the rules above cannot see. Each is worth a look.
  const unread = git('ls-files').filter(
    (file) => !isTest(file) && !file.startsWith('scripts/') && !isSetup(file) && readersOf(file)?.length === 0,
  );
  for (const file of unread) console.log(file);
  console.log(`${unread.length} file(s) no test reads by a name the rules know.`);
  process.exit(0);
}

for (const test of CONTRACT) add(test, 'contract');
const sources = [];
// A change to how tests run concerns every test: no subset stands for it.
const setup = changed.filter(isSetup);
const unread = [];
/** Own configs whose tests the root run does not include: run with the config itself. */
const apart = [];
for (const file of changed) {
  if (file === 'scripts/install.mjs' || file === 'scripts/verify-package.mjs') {
    add('packages/cli/test/install.test.ts', 'runs the source installer');
    add('packages/cli/test/no-download.test.ts', 'reads the commands the installer prints');
  }
  if (file === 'scripts/test-changed.mjs') add('packages/cli/test/test-changed.test.ts', 'runs this script');
  if (file.startsWith('scripts/ci/')) add('packages/cli/test/ci-plan.test.ts', 'tests the plan');
  if (setup.includes(file) || file.startsWith('scripts/')) continue;
  if (isOwnConfig(file)) {
    const { patterns, tests } = ownConfigTests(file);
    for (const test of tests) add(test, `runs with ${file}`);
    if (!tests.length) apart.push(`${file} (${patterns.join(', ')})`);
    continue;
  }
  if (isTest(file)) {
    if (exists(file)) add(file, 'changed');
    continue;
  }
  for (const test of pathReadersOf(file)) add(test, `reads ${file} by its path`);
  for (const [test, why] of buildRunnersOf(file)) add(test, why);
  const readers = readersOf(file);
  // The README and the guide link to headings and files across the repository.
  if (file.endsWith('.md') || file.startsWith('skills/'))
    add('packages/cli/test/guide-links.test.ts', `links to ${file}`);
  // A helper module of the tests is both imported and, through textOf, read.
  if (isModule(file) && exists(file) && (!readers || /\/test\/[^/]+$/.test(file))) sources.push(file);
  if (!readers) continue;
  if (!readers.length) unread.push(file);
  for (const test of readers) add(test, `reads ${file}`);
}

console.log(
  `Changed ${given ? '(--changed)' : `since ${base}`}: ${changed.length} file(s), ${sources.length} source module(s).`,
);
if (setup.length)
  console.log(`  ${setup.join(', ')} changed: that concerns every test, run pnpm test:ci (or pnpm test).`);
if (apart.length)
  console.log(`  ${apart.join(', ')} changed: its tests are not in pnpm test, run them with that config.`);
for (const [test, why] of reasons) console.log(`  ${test}  (${why})`);
if (sources.length) console.log(`  and the tests importing: ${sources.join(', ')}`);
if (unread.length) console.log(`  read by no test: ${unread.join(', ')}`);
for (const test of all) builtFor(test);
if (unfollowed.size)
  console.log(
    `  ${unfollowed.size} test(s) name a package in a way the script does not follow, and run for any change of its build (--unfollowed lists them).`,
  );
if (args.includes('--unfollowed'))
  for (const [test, packages] of unfollowed) console.log(`    ${test}: ${packages.join(', ')}`);
if (matrixReasons.length)
  console.log(`  and the edit matrix (pnpm test:matrix:ci, on GitHub; not run here), for: ${matrixReasons.join(', ')}`);
// After --list the script ends by itself: process.exit() drops what the reader of a pipe has not taken yet, on Linux the end of a long list.
if (!list) {
  // TACTIQL_TESTS=changed: a test may run less of itself here than in pnpm test (the library oracle, one backend).
  const run = (command, rest) =>
    spawnSync(command, rest, { cwd: root, stdio: 'inherit', env: { ...process.env, TACTIQL_TESTS: 'changed' } })
      .status ?? 1;
  const build = run('pnpm', ['build']);
  if (build !== 0) process.exit(build);

  // Vitest includes test files passed to related. A contract test may also import a changed module.
  const tests = [...reasons.keys()];
  process.env.TACTIQL_EDITED = changed.filter(isTest).join(',');
  const config = args.includes('--all') ? [] : ['--config', 'vitest.changed.config.ts'];
  process.exit(
    run('pnpm', [
      'exec',
      'vitest',
      ...(sources.length ? ['related', '--run', ...sources] : ['run']),
      ...tests,
      ...config,
    ]),
  );
}
