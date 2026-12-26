// TactiQL's own packages reached as files (`own-packages.ts`): a file one of them publishes is the package's code, not
// the project's, however the project reaches it (`paths` to the runtime's src, a workspace link); the rest of such a
// package, and any package of another name, is what it is to any app.
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { BuildSession, Compiler, resolveConfig, type BackendName } from '../src/index.ts';
import { isOwnPackagePath, MANIFESTS, tactiqlPackageOf } from '../src/shared/own-packages.ts';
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

const page =
  "import { startQuery } from './graphql';\nexport function page() {\n  return startQuery().todo({ id: 'x' })?.text;\n}\n";

describe("which files are TactiQL's own", () => {
  it('a file a package of TactiQL publishes, by its name and `files`; not its tests, and not a package of another name', () => {
    MANIFESTS.clear();
    const dir = scratch();
    write(
      join(dir, 'runtime', 'package.json'),
      JSON.stringify({ name: '@tactiql/runtime', files: ['dist', './src/'] }),
    );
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
    // A package.json that says nothing of a package.
    for (const [name, text] of Object.entries({ none: 'null', list: '[]', broken: '{' })) {
      write(join(dir, name, 'package.json'), text);
      expect(isOwnPackagePath(write(join(dir, name, 'src', 'index.ts'), '')), name).toBe(false);
    }
    // Installed, a package is a package's anyway (`isExternalPath`), and TactiQL's by its directory's name.
    const installed = write(join(dir, 'app', 'node_modules', '@tactiql', 'runtime', 'dist', 'index.d.ts'), '');
    const other = write(join(dir, 'app', 'node_modules', '@tactiql', 'shop', 'dist', 'index.d.ts'), '');
    expect(isOwnPackagePath(installed)).toBe(false);
    expect(tactiqlPackageOf(installed)).toBe('@tactiql/runtime');
    const dependency = join(dir, 'app', 'node_modules', '@tactiql', 'runtime', 'node_modules', 'other');
    expect(tactiqlPackageOf(join(dependency, 'index.d.ts'))).toBeUndefined();
    expect(
      tactiqlPackageOf(join(dependency, 'node_modules', '@tactiql', 'next', 'index.d.ts').replaceAll('/', '\\')),
    ).toBe('@tactiql/next');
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
    expect(isOwnPackagePath(join(repo, 'packages', 'compiler', 'test', 'fixtures', 'app', 'src', 'Todo.tsx'))).toBe(
      false,
    );
    expect(isOwnPackagePath(join(repo, 'examples', 'todos', 'src', 'App.tsx'))).toBe(false);
  });
});

describe.each<BackendName>(['typescript', 'tsrs'])("TactiQL's own packages on %s", (backend) => {
  it(
    'a project that includes files a package of TactiQL publishes is an error of its config, which names the package.json',
    async () => {
      const dir = scratch();
      // Run from inside the published src of a package named @tactiql/runtime.
      write(join(dir, 'runtime', 'package.json'), JSON.stringify({ name: '@tactiql/runtime', files: ['src'] }));
      const inside = app(join(dir, 'runtime', 'src', 'app'), { 'Page.ts': page });
      await expect(Compiler.create(resolveConfig({ root: inside, schema: 'schema.graphql', backend }))).rejects.toThrow(
        `tactiql: ${join(inside, 'src', 'Page.ts')} is a file of @tactiql/runtime, a package TactiQL publishes ` +
          `(${join(dir, 'runtime', 'package.json')} names it "@tactiql/runtime" and publishes "src" ("files")), so it is that package's code ` +
          `and is not compiled as the project's, yet ${join(inside, 'tsconfig.json')} includes it. Compile the app from a directory ` +
          'outside the package, or, if it is your app, give its package.json a name of its own.',
      );
      // An app named as one of TactiQL's packages.
      const named = app(join(dir, 'named'), { 'Page.ts': page }, { name: '@tactiql/runtime' });
      await expect(Compiler.create(resolveConfig({ root: named, schema: 'schema.graphql', backend }))).rejects.toThrow(
        `tactiql: ${join(named, 'src', 'Page.ts')} is a file of @tactiql/runtime, a package TactiQL publishes ` +
          `(${join(named, 'package.json')} names it "@tactiql/runtime" and has no "files": every file of it is published), so it is ` +
          `that package's code and is not compiled as the project's, yet ${join(named, 'tsconfig.json')} includes it. Compile the app ` +
          'from a directory outside the package, or, if it is your app, give its package.json a name of its own.',
      );
      // Of the scope, not of TactiQL: an app.
      const shop = app(join(dir, 'shop'), { 'Page.ts': page }, { name: '@tactiql/shop' });
      const compiler = await Compiler.create(resolveConfig({ root: shop, schema: 'schema.graphql', backend }));
      try {
        expect(compiler.sourceFiles()).toContain(join(shop, 'src', 'Page.ts'));
        expect(compiler.check().operations.map((operation) => operation.name)).toEqual(['Page_pageQuery']);
      } finally {
        compiler.close();
      }
    },
    compileLimit(2),
  );

  it(
    "a form package's useForm in the @tactiql scope or under a packages/runtime path is any form package's: TactiQL's own are the six names",
    async () => {
      // react-hook-form's shape (`formMade`): the paths its methods are given select those fields. The rule is on where
      // react-hook-form is in the program, for it and the packages that depend on it (`formPackages`): a package of the
      // @tactiql scope, or one at a packages/runtime path, is such a package like any other, reached by name or by path.
      const forms =
        'type Path<T> = { [K in keyof T & string]: NonNullable<T[K]> extends object ? K | `${K}.${keyof NonNullable<T[K]> & string}` : K }[keyof T & string];\n' +
        'export declare function useForm<T>(options: { defaultValues?: T }): { register<N extends Path<T>>(name: N): { name: N }; getValues(): T };\n';
      const formPage = (from: string) =>
        `import { startQuery } from './graphql';\nimport { useForm } from '${from}';\n` +
        "export function page() {\n  const todo = startQuery().todo({ id: 'x' })!;\n  const form = useForm({ defaultValues: todo });\n  return [form.register('text'), form.register('author.name')];\n}\n";
      const dir = scratch();
      const root = app(join(dir, 'app'), {
        'Plain.ts': formPage('react-hook-form'),
        'Scoped.ts': formPage('@tactiql/forms'),
        'Pathed.ts': formPage('../../packages/runtime/forms'),
      });
      const depends = { peerDependencies: { 'react-hook-form': '*' } };
      write(
        join(root, 'node_modules', 'react-hook-form', 'package.json'),
        JSON.stringify({ name: 'react-hook-form', types: 'index.d.ts' }),
      );
      write(join(root, 'node_modules', 'react-hook-form', 'index.d.ts'), forms);
      write(
        join(root, 'node_modules', '@tactiql', 'forms', 'package.json'),
        JSON.stringify({ name: '@tactiql/forms', types: 'index.d.ts', ...depends }),
      );
      write(join(root, 'node_modules', '@tactiql', 'forms', 'index.d.ts'), forms);
      write(join(dir, 'packages', 'runtime', 'package.json'), JSON.stringify({ name: 'my-runtime', ...depends }));
      write(join(dir, 'packages', 'runtime', 'forms.d.ts'), forms);
      const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
      try {
        const seen = (name: string) => {
          const output = compiler.transform(join(root, 'src', name))!;
          return {
            documents: output.operations.map((operation) => operation.document.replace(/\w+_pageQuery/, 'pageQuery')),
            codes: output.diagnostics.map((diagnostic) => diagnostic.code),
          };
        };
        const plain = seen('Plain.ts');
        expect(plain.codes).toEqual([]);
        expect(plain.documents.join('\n')).toMatch(/\btext\b/);
        expect(plain.documents.join('\n')).toMatch(/author \{[^}]*\bname\b/);
        expect(seen('Scoped.ts')).toEqual(plain);
        expect(seen('Pathed.ts')).toEqual(plain);
      } finally {
        compiler.close();
      }
    },
    compileLimit(2),
  );

  it(
    "an output depends on the runtime's source it reaches, which is no module of the project: an edit of the runtime compiles it again",
    async () => {
      const root = app(scratch(), {
        'Page.ts':
          "import { refetch, startQuery } from './graphql';\nexport function page() {\n  const query = startQuery();\n  void refetch(query);\n  return query.todo({ id: 'x' })?.text;\n}\n",
      });
      const runtime = join(repo, 'packages', 'runtime', 'src');
      writeFileSync(
        join(root, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            target: 'es2023',
            module: 'esnext',
            moduleResolution: 'bundler',
            strict: true,
            noEmit: true,
            skipLibCheck: true,
            types: [],
            paths: { '@tactiql/runtime': [join(runtime, 'index.ts')], '@tactiql/runtime/*': [join(runtime, '*.ts')] },
          },
          include: ['src'],
        }),
      );
      const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
      try {
        const pageFile = join(root, 'src', 'Page.ts');
        expect(compiler.sourceFiles().filter((file) => file.startsWith(runtime))).toEqual([]);
        compiler.transform(pageFile);
        // The import graph keeps the package's files: they can change (an edit, a new build), and what imports them with them.
        const depends = compiler.dependencyOf(pageFile).files;
        expect(depends).toContain(join(runtime, 'react.ts'));
        expect(depends).toContain(join(repo, 'packages', 'runtime', 'package.json'));
        expect(compiler.reachedFrom([pageFile])).toContain(join(runtime, 'index.ts'));
      } finally {
        compiler.close();
      }
    },
    compileLimit(2),
  );

  it(
    "update() with a package.json changed keeps no answer of the package.json before: a file TactiQL's own package published is the project's",
    async () => {
      const dir = scratch();
      const manifest = write(
        join(dir, 'helpers', 'package.json'),
        JSON.stringify({ name: '@tactiql/next', files: ['src'] }),
      );
      const helper = write(
        join(dir, 'helpers', 'src', 'label.ts'),
        'export const label = (text: string) => `${text}!`;\n',
      );
      const root = app(join(dir, 'app'), {
        'Page.ts':
          "import { startQuery } from './graphql';\nimport { label } from '../../helpers/src/label';\n" +
          "export function page() {\n  return label(startQuery().todo({ id: 'x' })?.text ?? '');\n}\n",
      });
      const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
      try {
        expect(compiler.sourceFiles()).not.toContain(helper);
        writeFileSync(manifest, JSON.stringify({ name: 'helpers', files: ['src'] }));
        compiler.update({ changed: [manifest] });
        expect(compiler.sourceFiles()).toContain(helper);
        writeFileSync(manifest, JSON.stringify({ name: '@tactiql/next', files: ['src'] }));
        compiler.update({ changed: [manifest] });
        expect(compiler.sourceFiles()).not.toContain(helper);
      } finally {
        compiler.close();
      }
    },
    compileLimit(2),
  );

  it(
    "a change of the package.json that makes a file TactiQL's own reaches a running session: the file is the project's again",
    async () => {
      const dir = scratch();
      const manifest = write(
        join(dir, 'helpers', 'package.json'),
        JSON.stringify({ name: '@tactiql/next', files: ['src'] }),
      );
      const helper = write(
        join(dir, 'helpers', 'src', 'label.ts'),
        'export const label = (text: string) => `${text}!`;\n',
      );
      const root = app(join(dir, 'app'), {
        'Page.ts':
          "import { startQuery } from './graphql';\nimport { label } from '../../helpers/src/label';\n" +
          "export function page() {\n  return label(startQuery().todo({ id: 'x' })?.text ?? '');\n}\n",
      });
      const session = new BuildSession({ config: { root, schema: 'schema.graphql', backend } });
      try {
        await session.start(root, { serve: true, production: false });
        const compiler = session.compiler!;
        const pageFile = join(root, 'src', 'Page.ts');
        expect(session.transform(pageFile, readFileSync(pageFile, 'utf8'))!.code).toBeDefined();
        expect(compiler.sourceFiles()).not.toContain(helper);
        expect(compiler.manifestFiles()).toContain(manifest);
        expect(compiler.configFiles()).toContain(manifest);
        writeFileSync(manifest, JSON.stringify({ name: 'helpers', files: ['src'] }));
        // Taken as a change (its digest differs), the compiler takes it in, as a change of the tsconfig: the label is the project's.
        // (Page's output is the same with it: no module is handed out again.)
        expect(session.changed([{ file: manifest, event: 'update' }])).toEqual([]);
        expect(session.lastChanged).toEqual([manifest]);
        expect(session.compiler!.sourceFiles()).toContain(helper);
      } finally {
        session.close();
      }
    },
    compileLimit(2),
  );
});
