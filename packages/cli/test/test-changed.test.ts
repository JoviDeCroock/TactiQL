/**
 * `pnpm test:changed` (scripts/test-changed.mjs): the tests it names for changed files, given
 * with `--changed=` in place of git's. A test that reads a source module as text by its path
 * (it imports nothing of it, so `vitest related` cannot see it) is named for a change to it, and
 * so is a test that runs a package as built (its `dist`, which `vitest related` does not follow
 * back to the sources) for a change to a module that build is made of.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const script = join(repo, 'scripts', 'test-changed.mjs');

const run = (...args: string[]) => {
  const result = spawnSync(process.execPath, [script, ...args], { cwd: repo, encoding: 'utf8' });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
};
/** The tests `--list` names for the files, each with its reason. */
const named = (...files: string[]) =>
  run('--list', `--changed=${files.join(',')}`)
    .split('\n')
    .map((line) => /^ {2}(\S+\.test\.ts) {2}\((.*)\)$/.exec(line))
    .filter((match) => match !== null)
    .map(([, test, why]) => [test, why]);

describe('test-changed', () => {
  it("names the tests that read a source module by its path: SOUNDNESS.md's tables of the analysis, and fields.test.ts of added-fields.ts", () => {
    expect(named('packages/compiler/src/analysis/resolution/resolved-calls.ts')).toEqual(
      expect.arrayContaining([
        [
          'packages/compiler/test/foreignReads.test.ts',
          'reads packages/compiler/src/analysis/resolution/resolved-calls.ts by its path',
        ],
        [
          'packages/compiler/test/soundnessSites.test.ts',
          'reads packages/compiler/src/analysis/resolution/resolved-calls.ts by its path',
        ],
      ]),
    );
    expect(named('packages/compiler/src/link/operation/added-fields.ts')).toEqual(
      expect.arrayContaining([
        [
          'packages/compiler/test/fields.test.ts',
          'reads packages/compiler/src/link/operation/added-fields.ts by its path',
        ],
      ]),
    );
    // Not every test of the package: one that names no module of its src directory is left to `vitest related`.
    expect(named('packages/compiler/src/analysis/resolution/resolved-calls.ts').map(([test]) => test)).not.toContain(
      'packages/compiler/test/fixtures.test.ts',
    );
  });

  it('names the tests of a fixture project for a file its tsconfig.json takes from another', () => {
    const file = 'packages/compiler/test/fixtures/app/src/jsx.d.ts';
    expect(named(file)).toContainEqual(['packages/compiler/test/guards.test.ts', `reads ${file}`]);
  });

  it("names the tests that run the CLI as built for a change to any module the CLI is built from, the compiler's included", () => {
    const cli = named('packages/cli/src/index.ts');
    for (const test of [
      'packages/cli/test/examples.test.ts',
      'packages/cli/test/snippets.test.ts',
      'packages/vite-plugin/test/manifest.test.ts',
      'examples/adopt-urql/test/unit.test.ts',
    ]) {
      expect(cli).toContainEqual([test, 'runs bin/tactiql.js: built from packages/cli/src/index.ts']);
    }
    expect(named('packages/compiler/src/link/link.ts')).toContainEqual([
      'packages/cli/test/examples.test.ts',
      'runs bin/tactiql.js: built from packages/compiler/src/link/link.ts',
    ]);
    expect(named('packages/cli/bin/tactiql.js')).toContainEqual([
      'packages/cli/test/examples.test.ts',
      'runs bin/tactiql.js: built from packages/cli/bin/tactiql.js',
    ]);
    // The CLI imports nothing of the runtime: the `import` of '@tactiql/runtime' in the client init writes is text in a template literal.
    expect(named('packages/runtime/src/react.ts').filter(([, why]) => why?.startsWith('runs bin/tactiql.js'))).toEqual(
      [],
    );
  });

  it('names the tests that load a package as built: by an import of @tactiql/<name>, ../dist, a copy of its dist, or a project they run', () => {
    expect(named('packages/compiler/src/link/link.ts')).toContainEqual([
      'packages/next/test/routes.test.ts',
      'imports @tactiql/compiler: built from packages/compiler/src/link/link.ts',
    ]);
    const runtime = named('packages/runtime/src/react.ts');
    expect(runtime).toContainEqual([
      'packages/runtime/test/hydrate.test.ts',
      'imports ../dist: built from packages/runtime/src/react.ts',
    ]);
    expect(runtime).toContainEqual([
      'packages/compiler/test/framework.test.ts',
      "copies packages/runtime/dist, compiles against packages/runtime's built declarations: built from packages/runtime/src/react.ts",
    ]);
    // A test of an example: the example's app and configs load the packages (its own vitest, started by unit.test.ts, too).
    expect(runtime).toContainEqual([
      'examples/todos/test/unit.test.ts',
      'a test of examples/todos, which depends on @tactiql/runtime: built from packages/runtime/src/react.ts',
    ]);
    // Named any other way (here: in the code of a project the test writes and builds): selected all the same.
    expect(named('packages/runtime/src/react.ts')).toContainEqual([
      'packages/cli/test/init.test.ts',
      'names runtime in a way the script does not follow: built from packages/runtime/src/react.ts',
    ]);
    // A project of the test directory with a vitest config, which the test copies and runs.
    expect(named('packages/vite-plugin/src/index.ts')).toContainEqual([
      'packages/vite-plugin/test/vitest.test.ts',
      'runs packages/vite-plugin/test/vitest-fixture, whose vitest.config.ts imports @tactiql/vite-plugin: built from packages/vite-plugin/src/index.ts',
    ]);
  });

  it("names the tests that read an example's README or generated code", () => {
    expect(named('examples/todos/README.md')).toContainEqual([
      'packages/cli/test/examples.test.ts',
      'reads examples/todos/README.md',
    ]);
    const generated = named('examples/todos/src/graphql.ts');
    expect(generated).toContainEqual(['packages/cli/test/examples.test.ts', 'reads examples/todos/src/graphql.ts']);
    expect(generated).toContainEqual(['examples/todos/test/unit.test.ts', 'reads examples/todos/src/graphql.ts']);
  });

  it("names, for a change of each package's main module, every test that names the package's bin or dist and every test of an example that depends on the package", () => {
    // Found here by what the files say, not by the script's rules: a new way to reach built code that the rules miss turns this red.
    const testsIn = (dir: string): string[] =>
      !existsSync(dir)
        ? []
        : readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
            entry.isDirectory()
              ? ['fixtures', 'node_modules', '.scratch'].includes(entry.name)
                ? []
                : testsIn(join(dir, entry.name))
              : entry.name.endsWith('.test.ts')
                ? [relative(repo, join(dir, entry.name))]
                : [],
          );
    const packages = readdirSync(join(repo, 'packages')).filter((pkg) =>
      existsSync(join(repo, 'packages', pkg, 'src', 'index.ts')),
    );
    const tests = packages.flatMap((pkg) => testsIn(join(repo, 'packages', pkg, 'test')));
    const examples = readdirSync(join(repo, 'examples')).filter((name) =>
      existsSync(join(repo, 'examples', name, 'package.json')),
    );
    expect(packages).toEqual(expect.arrayContaining(['cli', 'compiler', 'runtime', 'vite-plugin']));
    for (const pkg of packages) {
      const runsBuilt = (test: string) => {
        const text = readFileSync(join(repo, test), 'utf8');
        const own = test.startsWith(`packages/${pkg}/test/`);
        return (
          text.includes(`${pkg}/bin/`) ||
          text.includes(`'${pkg}', 'bin'`) ||
          (own && /['"]\.\.\/(dist|bin)\/|'\.\.', '(dist|bin)'/.test(text))
        );
      };
      const depends = examples.filter((name) => {
        const manifest = JSON.parse(readFileSync(join(repo, 'examples', name, 'package.json'), 'utf8')) as {
          dependencies?: object;
          devDependencies?: object;
        };
        return `@tactiql/${pkg}` in { ...manifest.dependencies, ...manifest.devDependencies };
      });
      const expected = [
        ...tests.filter(runsBuilt),
        ...depends.flatMap((name) => testsIn(join(repo, 'examples', name, 'test'))),
      ];
      const selected = new Set(named(`packages/${pkg}/src/index.ts`).map(([test]) => test));
      expect(
        expected.filter((test) => !selected.has(test)),
        `packages/${pkg}/src/index.ts`,
      ).toEqual([]);
    }
  });

  it("names, for a package's or an example's own vitest config, the tests it includes; only the root configs concern every test", () => {
    const everyTest = 'changed: that concerns every test, run pnpm test:ci (or pnpm test).';
    // The example's own tests run Vitest with it.
    expect(named('examples/next/vitest.unit.config.ts')).toContainEqual([
      'examples/next/test/unit.test.ts',
      'runs with examples/next/vitest.unit.config.ts',
    ]);
    expect(run('--list', '--changed=examples/next/vitest.unit.config.ts')).not.toContain(everyTest);
    // The end-to-end test's: no test of the root run includes it.
    const e2e = run('--list', '--changed=examples/next/vitest.config.ts');
    expect(e2e).toContain(
      'examples/next/vitest.config.ts (e2e/**/*.test.ts) changed: its tests are not in pnpm test, run them with that config.',
    );
    expect(e2e).not.toContain(everyTest);
    // A package's: its tests, and no other package's.
    const compiler = named('packages/compiler/vitest.config.ts');
    expect(compiler).toContainEqual([
      'packages/compiler/test/fixtures.test.ts',
      'runs with packages/compiler/vitest.config.ts',
    ]);
    expect(
      compiler.filter(([test, why]) => why !== 'contract' && !test!.startsWith('packages/compiler/test/')),
    ).toEqual([]);
    for (const file of ['vitest.config.ts', 'vitest.shared.ts', 'vitest.matrix.config.ts'])
      expect(run('--list', `--changed=${file}`)).toContain(`${file} ${everyTest}`);
    // The edit matrix has a separate config. Its shared test runs only there.
    const matrix = run('--list', '--changed=packages/compiler/test/editMatrixTest.ts');
    expect(matrix).toContain('pnpm test:matrix');
    expect(matrix).not.toContain(everyTest);
  });

  it('names its own test for a change to the script', () => {
    expect(named('scripts/test-changed.mjs')).toContainEqual([
      'packages/cli/test/test-changed.test.ts',
      'runs this script',
    ]);
  });
});
