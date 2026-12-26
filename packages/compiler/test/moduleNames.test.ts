import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { moduleNamesFor } from '../src/project/module-names.ts';
import { Compiler, resolveConfig } from '../src/index.ts';
import { compileLimit } from '../../../vitest.shared.ts';
import { runtimeStub } from './projectRuntime.ts';

const root = '/app';
const names = (files: string[], packages: string[] = []) => {
  const found = moduleNamesFor(
    files.map((file) => `${root}/${file}`),
    root,
    (dir) => packages.includes(dir.slice(root.length + 1)),
  );
  return Object.fromEntries([...found].map(([file, name]) => [file.slice(root.length + 1), name]));
};

describe('module names', () => {
  it('are base names where no other module has the base name', () => {
    expect(names(['src/TodoList.tsx', 'src/user-list.tsx', 'src/queries.ts'])).toEqual({
      'src/TodoList.tsx': 'TodoList',
      'src/user-list.tsx': 'user_list',
      'src/queries.ts': 'queries',
    });
  });

  it('take the nearest directories that tell two modules of one base name apart', () => {
    expect(names(['src/features/users/List.tsx', 'src/features/orders/List.tsx'])).toEqual({
      'src/features/users/List.tsx': 'users_List',
      'src/features/orders/List.tsx': 'orders_List',
    });
  });

  it('rename only the modules a third module of the base name meets', () => {
    expect(names(['src/features/users/List.tsx', 'src/features/orders/List.tsx', 'src/admin/users/List.tsx'])).toEqual({
      'src/features/users/List.tsx': 'features_users_List',
      'src/features/orders/List.tsx': 'orders_List',
      'src/admin/users/List.tsx': 'admin_users_List',
    });
  });

  it('keep the base name of a module above the others', () => {
    expect(names(['src/BookDetails.tsx', 'src/before/BookDetails.tsx'])).toEqual({
      'src/BookDetails.tsx': 'BookDetails',
      'src/before/BookDetails.tsx': 'before_BookDetails',
    });
  });

  it('tell apart base names that differ only in case', () => {
    expect(names(['src/list.tsx', 'src/a/List.tsx'])).toEqual({
      'src/list.tsx': 'list',
      'src/a/List.tsx': 'a_List',
    });
  });

  it('give a test beside its module the module name, and never rename a module for a test elsewhere', () => {
    expect(
      names(['src/List.tsx', 'src/List.test.tsx', 'test/List.test.tsx', 'src/app/actions.ts', 'test/actions.test.tsx']),
    ).toEqual({
      'src/List.tsx': 'List',
      'src/List.test.tsx': 'List',
      'test/List.test.tsx': 'test_List',
      'src/app/actions.ts': 'actions',
      'test/actions.test.tsx': 'test_actions',
    });
  });

  it('skip a directory named as the file, which tells nothing apart', () => {
    expect(names(['src/shapes.tsx', 'src/context/shapes/shapes.tsx'])).toEqual({
      'src/shapes.tsx': 'shapes',
      'src/context/shapes/shapes.tsx': 'context_shapes',
    });
  });

  it("name a package's index src alone, and by its package beside another package's", () => {
    expect(
      names(
        ['packages/ui/src/index.tsx', 'packages/ui/src/TodoCard.tsx', 'packages/web/src/TodoCard.tsx'],
        ['packages/ui', 'packages/web'],
      ),
    ).toEqual({
      'packages/ui/src/index.tsx': 'src',
      'packages/ui/src/TodoCard.tsx': 'ui_TodoCard',
      'packages/web/src/TodoCard.tsx': 'web_TodoCard',
    });
    expect(
      names(['packages/ui/src/index.tsx', 'packages/core/src/index.ts'], ['packages/ui', 'packages/core']),
    ).toEqual({
      'packages/ui/src/index.tsx': 'ui',
      'packages/core/src/index.ts': 'core',
    });
    // An index elsewhere is named by its directory, as it always was.
    expect(names(['src/todos/index.tsx'])).toEqual({ 'src/todos/index.tsx': 'todos' });
  });

  it('are a function of the set of paths: the same whatever order the files are found in', () => {
    const files = [
      'src/features/users/List.tsx',
      'src/features/orders/List.tsx',
      'src/admin/users/List.tsx',
      'src/List.test.tsx',
      'test/List.test.tsx',
      'src/list.tsx',
      'src/a/b/List.tsx',
      'src/c/b/List.tsx',
    ];
    const expected = names(files);
    for (let shift = 1; shift < files.length; shift++) {
      expect(names([...files.slice(shift), ...files.slice(0, shift)])).toEqual(expected);
      expect(names([...files.slice(shift), ...files.slice(0, shift)].reverse())).toEqual(expected);
    }
    // Two places as deep, nearer the root than the rest: neither keeps the name.
    expect(names(['src/a/List.tsx', 'src/b/List.tsx', 'src/c/d/List.tsx'])).toEqual({
      'src/a/List.tsx': 'a_List',
      'src/b/List.tsx': 'b_List',
      'src/c/d/List.tsx': 'd_List',
    });
  });

  it('spell the directories as the path does', () => {
    expect(names(['src/Users/List.tsx', 'src/orders/List.tsx'])).toEqual({
      'src/Users/List.tsx': 'Users_List',
      'src/orders/List.tsx': 'orders_List',
    });
  });

  it('name a Next route file by its route', () => {
    expect(
      names([
        'src/app/page.tsx',
        'src/app/todos/[id]/page.tsx',
        'src/app/(shop)/cart/page.tsx',
        'src/app/inbox/page.tsx',
      ]),
    ).toEqual({
      'src/app/page.tsx': 'page',
      'src/app/todos/[id]/page.tsx': 'todos_id_page',
      'src/app/(shop)/cart/page.tsx': 'shop_cart_page',
      'src/app/inbox/page.tsx': 'inbox_page',
    });
  });

  it("never take a directory for a module of one of TactiQL's own packages the project compiles from source, whichever is named first", async () => {
    // As a test of the runtime compiles it: `paths` to the runtime's src/errors.ts, beside the app's src/Errors.tsx.
    const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-names-')));
    const app = join(dir, 'app');
    const own = join(dir, 'runtime', 'src', 'errors.ts');
    const errors = join(app, 'src', 'Errors.tsx');
    try {
      mkdirSync(dirname(own), { recursive: true });
      writeFileSync(join(dir, 'runtime', 'package.json'), JSON.stringify({ name: '@tactiql/runtime' }));
      writeFileSync(own, 'export const reason = 1;\n');
      mkdirSync(join(app, 'src'), { recursive: true });
      copyFileSync(join(fixture, 'schema.graphql'), join(app, 'schema.graphql'));
      copyFileSync(join(fixture, 'tsconfig.json'), join(app, 'tsconfig.json'));
      writeFileSync(
        errors,
        "import { reason } from '../../runtime/src/errors';\nexport function Errors() {\n  return reason;\n}\n",
      );
      for (const first of [own, errors]) {
        const compiler = await Compiler.create(
          resolveConfig({ root: app, schema: 'schema.graphql', backend: 'typescript' }),
        );
        try {
          compiler.moduleNameFor(first);
          expect(compiler.moduleNameFor(errors)).toBe('Errors');
          expect(compiler.namesakesOf(errors)).toEqual([]);
        } finally {
          compiler.close();
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it(
    "list the program's files once per program, however many modules are named",
    async () => {
      // Every module's name is asked on each compile, some of them often: an answer that walked
      // the program's files made a project of n modules cost n passes over them, each time a file changed.
      const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-names-')));
      const files = [
        'src/users/List.tsx',
        'src/orders/List.tsx',
        'src/Detail.tsx',
        'src/admin/Detail.tsx',
        'src/Home.tsx',
        'src/About.tsx',
      ].map((file) => join(dir, file));
      const listed = vi.spyOn(Compiler.prototype as unknown as { namingFiles(): string[] }, 'namingFiles');
      try {
        copyFileSync(join(fixture, 'schema.graphql'), join(dir, 'schema.graphql'));
        copyFileSync(join(fixture, 'tsconfig.json'), join(dir, 'tsconfig.json'));
        for (const file of files) {
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, 'export const one = 1;\n');
        }
        const compiler = await Compiler.create(
          resolveConfig({ root: dir, schema: 'schema.graphql', backend: 'typescript' }),
        );
        try {
          listed.mockClear();
          const named = () => files.map((file) => compiler.moduleNameFor(file));
          expect(named()).toEqual(['users_List', 'orders_List', 'Detail', 'admin_Detail', 'Home', 'About']);
          expect(named()).toEqual(['users_List', 'orders_List', 'Detail', 'admin_Detail', 'Home', 'About']);
          expect(files.map((file) => compiler.namesakesOf(file).length)).toEqual([1, 1, 1, 1, 0, 0]);
          // A file that is not in the program is named among them, without another pass.
          expect(compiler.moduleNameFor(join(dir, 'src/new/Home.tsx'))).toBe('new_Home');
          expect(compiler.moduleNameFor(join(dir, 'src/new/Home.tsx'))).toBe('new_Home');
          expect(listed).toHaveBeenCalledTimes(1);
        } finally {
          compiler.close();
        }
      } finally {
        listed.mockRestore();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    compileLimit(1),
  );

  it(
    'are listed in a result by the base names its code holds, as each emitter writes them',
    async () => {
      // A read whose arguments are checked at run time names the fragment it reads in; a file of its base name coming
      // or going renames that fragment, which webpack and Rspack would not compile again without this record.
      const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-names-')));
      const file = (name: string) => join(dir, 'src', name);
      try {
        copyFileSync(join(fixture, 'schema.graphql'), join(dir, 'schema.graphql'));
        copyFileSync(join(fixture, 'tsconfig.json'), join(dir, 'tsconfig.json'));
        mkdirSync(file('sized'), { recursive: true });
        copyFileSync(runtimeStub, file('runtime.d.ts'));
        writeFileSync(
          file('sized/avatar.ts'),
          "import type { User } from '../graphql';\n\nexport class Sizes {\n  static size = 40;\n}\nexport function sizedAvatar(user: User) {\n  return user.avatar({ size: Sizes.size });\n}\n",
        );
        writeFileSync(
          file('avatars.ts'),
          "import { startQuery } from './graphql';\nimport { sizedAvatar } from './sized/avatar';\n\nexport const avatars = () => startQuery().viewer?.todos.map((todo) => sizedAvatar(todo.author));\n",
        );
        // The app's own text that looks like a name is the app's: no emitter wrote it.
        writeFileSync(file('plain.ts'), "export const label = 'avatar_sizedAvatar_user and title_';\n");
        const compiler = await Compiler.create(
          resolveConfig({ root: dir, schema: 'schema.graphql', backend: 'typescript' }),
        );
        try {
          const compiled = (name: string, verify: boolean) => {
            const result = compiler.transform(file(name), compiler.sourceTextOf(file(name))!, { verify })!;
            return { code: result.code ?? '', names: result.namesInCode, operations: result.operations.length };
          };
          const checked = compiled('sized/avatar.ts', true);
          expect(checked.code).toContain('"avatar_sizedAvatar_user"');
          expect(checked).toMatchObject({ names: ['avatar'], operations: 0 });
          // Without the check the read compiles to its response key: no name in the code.
          expect(compiled('sized/avatar.ts', false)).toMatchObject({ names: [] });
          // A query's artifact holds its name and the fragments it spreads.
          expect(compiled('avatars.ts', false)).toMatchObject({ names: ['avatar', 'avatars'], operations: 1 });
          expect(compiled('plain.ts', true).names).toEqual([]);
        } finally {
          compiler.close();
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    compileLimit(1),
  );
});
