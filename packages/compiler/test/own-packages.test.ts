// TactiQL's own packages reached as files (`own-packages.ts`): a file one of them publishes is the package's code, not
// the project's, however the project reaches it (`paths` to the runtime's src, a workspace link); the rest of such a
// package, and any package of another name, is what it is to any app.
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';
import { isOwnPackagePath, MANIFESTS, tactiqlPackageOf } from '../src/own-packages.ts';
import { runtimeStub } from './projectRuntime.ts';

const repo = join(import.meta.dirname, '..', '..', '..');
const fixture = join(import.meta.dirname, 'fixtures', 'app');
const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-own-')));
  made.push(dir);
  return dir;
}

function write(file: string, text: string): string {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

/** An app of the fixture's schema and tsconfig at `root`, with these modules in its src. */
function app(root: string, modules: Record<string, string>, manifest?: object): string {
  copyFileSync(join(fixture, 'schema.graphql'), write(join(root, 'schema.graphql'), ''));
  copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
  if (manifest) write(join(root, 'package.json'), JSON.stringify(manifest));
  for (const [name, text] of Object.entries(modules)) write(join(root, 'src', name), text);
  copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
  return root;
}

const page = "import { startQuery } from './graphql';\nexport function page() {\n  return startQuery().todo({ id: 'x' })?.text;\n}\n";

describe("which files are TactiQL's own", () => {
  it('a file a package of TactiQL publishes, by its name and `files`; not its tests, and not a package of another name', () => {
    MANIFESTS.clear();
    const dir = scratch();
    write(join(dir, 'runtime', 'package.json'), JSON.stringify({ name: '@tactiql/runtime', files: ['dist', './src/'] }));
    const source = write(join(dir, 'runtime', 'src', 'index.ts'), '');
    const declared = write(join(dir, 'runtime', 'dist', 'index.d.ts'), '');
    const fixtureFile = write(join(dir, 'runtime', 'test', 'fixtures', 'app', 'src', 'Page.ts'), '');
    write(join(dir, 'whole', 'package.json'), JSON.stringify({ name: '@tactiql/next' }));
    const anywhere = write(join(dir, 'whole', 'test', 'helper.ts'), '');
    write(join(dir, 'shop', 'package.json'), JSON.stringify({ name: '@tactiql/shop' }));
    const shop = write(join(dir, 'shop', 'src', 'Page.ts'), '');
    write(join(dir, 'mine', 'packages', 'runtime', 'package.json'), JSON.stringify({ name: 'my-runtime' }));
    const mine = write(join(dir, 'mine', 'packages', 'runtime', 'src', 'index.ts'), '');
    expect(isOwnPackagePath(source)).toBe(true);
    expect(isOwnPackagePath(declared)).toBe(true);
    // TactiQL's tests compile their fixtures as projects: unpublished, they are a project's.
    expect(isOwnPackagePath(fixtureFile)).toBe(false);
    // Without `files`, a package publishes every file.
    expect(isOwnPackagePath(anywhere)).toBe(true);
    // The scope is not the rule: an app named @tactiql/shop is an app.
    expect(isOwnPackagePath(shop)).toBe(false);
    expect(tactiqlPackageOf(shop)).toBeUndefined();
    // Nor is a path: a monorepo's own packages/runtime is its own.
    expect(isOwnPackagePath(mine)).toBe(false);
    expect(tactiqlPackageOf(mine)).toBeUndefined();
    // Installed, a package is a package's anyway (`isExternalPath`), and TactiQL's by its directory's name.
    const installed = write(join(dir, 'app', 'node_modules', '@tactiql', 'runtime', 'dist', 'index.d.ts'), '');
    const other = write(join(dir, 'app', 'node_modules', '@tactiql', 'shop', 'dist', 'index.d.ts'), '');
    expect(isOwnPackagePath(installed)).toBe(false);
    expect(tactiqlPackageOf(installed)).toBe('@tactiql/runtime');
    expect(tactiqlPackageOf(other)).toBeUndefined();
    expect(tactiqlPackageOf(source)).toBe('@tactiql/runtime');
    // A workspace link: the checker names a file by its real path, the package's.
    const link = join(dir, 'app', 'node_modules', '@tactiql', 'linked');
    symlinkSync(join(dir, 'runtime'), link, 'dir');
    expect(isOwnPackagePath(realpathSync(join(link, 'src', 'index.ts')))).toBe(true);
  });

  it("this repository's packages: the runtime's src and dist are its, the compiler's fixtures are projects", () => {
    expect(isOwnPackagePath(join(repo, 'packages', 'runtime', 'src', 'index.ts'))).toBe(true);
    expect(isOwnPackagePath(join(repo, 'packages', 'runtime', 'dist', 'index.d.ts'))).toBe(true);
    expect(isOwnPackagePath(join(repo, 'packages', 'compiler', 'test', 'fixtures', 'app', 'src', 'Todo.tsx'))).toBe(false);
    expect(isOwnPackagePath(join(repo, 'examples', 'todos', 'src', 'App.tsx'))).toBe(false);
  });
});

describe.each<BackendName>(['typescript', 'tsrs'])("TactiQL's own packages on %s", (backend) => {
  it("an output depends on the runtime's source it reaches, which is no module of the project: an edit of the runtime compiles it again", async () => {
    const root = app(scratch(), { 'Page.ts': "import { refetch, startQuery } from './graphql';\nexport function page() {\n  const query = startQuery();\n  void refetch(query);\n  return query.todo({ id: 'x' })?.text;\n}\n" });
    const runtime = join(repo, 'packages', 'runtime', 'src');
    writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({
      compilerOptions: {
        target: 'es2023', module: 'esnext', moduleResolution: 'bundler', strict: true, noEmit: true, skipLibCheck: true, types: [],
        paths: { '@tactiql/runtime': [join(runtime, 'index.ts')], '@tactiql/runtime/*': [join(runtime, '*.ts')] },
      },
      include: ['src'],
    }));
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
    try {
      const pageFile = join(root, 'src', 'Page.ts');
      expect(compiler.sourceFiles().filter((file) => file.startsWith(runtime))).toEqual([]);
      compiler.transform(pageFile);
      // The import graph keeps the package's files: they can change (an edit, a new build), and what imports them with them.
      const depends = compiler.dependencyOf(pageFile).files;
      expect(depends).toContain(join(runtime, 'react.ts'));
      expect(compiler.reachedFrom([pageFile])).toContain(join(runtime, 'index.ts'));
    } finally {
      compiler.close();
    }
  }, compileLimit(2));

});
