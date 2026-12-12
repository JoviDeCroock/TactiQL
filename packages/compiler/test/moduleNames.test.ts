import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { moduleNamesFor } from '../src/analyze.ts';
import { Compiler, resolveConfig } from '../src/index.ts';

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
    expect(names(['src/List.tsx', 'src/List.test.tsx', 'test/List.test.tsx', 'src/app/actions.ts', 'test/actions.test.tsx'])).toEqual({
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
    expect(names(['packages/ui/src/index.tsx', 'packages/ui/src/TodoCard.tsx', 'packages/web/src/TodoCard.tsx'], ['packages/ui', 'packages/web'])).toEqual({
      'packages/ui/src/index.tsx': 'src',
      'packages/ui/src/TodoCard.tsx': 'ui_TodoCard',
      'packages/web/src/TodoCard.tsx': 'web_TodoCard',
    });
    expect(names(['packages/ui/src/index.tsx', 'packages/core/src/index.ts'], ['packages/ui', 'packages/core'])).toEqual({
      'packages/ui/src/index.tsx': 'ui',
      'packages/core/src/index.ts': 'core',
    });
    // An index elsewhere is named by its directory, as it always was.
    expect(names(['src/todos/index.tsx'])).toEqual({ 'src/todos/index.tsx': 'todos' });
  });

  it('are a function of the set of paths: the same whatever order the files are found in', () => {
    const files = [
      'src/features/users/List.tsx', 'src/features/orders/List.tsx', 'src/admin/users/List.tsx', 'src/List.test.tsx',
      'test/List.test.tsx', 'src/list.tsx', 'src/a/b/List.tsx', 'src/c/b/List.tsx',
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
    expect(names(['src/app/page.tsx', 'src/app/todos/[id]/page.tsx', 'src/app/(shop)/cart/page.tsx', 'src/app/inbox/page.tsx'])).toEqual({
      'src/app/page.tsx': 'page',
      'src/app/todos/[id]/page.tsx': 'todos_id_page',
      'src/app/(shop)/cart/page.tsx': 'shop_cart_page',
      'src/app/inbox/page.tsx': 'inbox_page',
    });
  });

  it("never take a directory for a module of one of NoGQL's own packages the project compiles from source, whichever is named first", async () => {
    // As a test of the runtime compiles it: `paths` to the runtime's src/errors.ts, beside the app's src/Errors.tsx.
    const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'nogql-names-')));
    const app = join(dir, 'app');
    const own = join(dir, 'runtime', 'src', 'errors.ts');
    const errors = join(app, 'src', 'Errors.tsx');
    try {
      mkdirSync(dirname(own), { recursive: true });
      writeFileSync(join(dir, 'runtime', 'package.json'), JSON.stringify({ name: '@nogql/runtime' }));
      writeFileSync(own, 'export const reason = 1;\n');
      mkdirSync(join(app, 'src'), { recursive: true });
      copyFileSync(join(fixture, 'schema.graphql'), join(app, 'schema.graphql'));
      copyFileSync(join(fixture, 'tsconfig.json'), join(app, 'tsconfig.json'));
      writeFileSync(errors, "import { reason } from '../../runtime/src/errors';\nexport function Errors() {\n  return reason;\n}\n");
      for (const first of [own, errors]) {
        const compiler = await Compiler.create(resolveConfig({ root: app, schema: 'schema.graphql', backend: 'typescript' }));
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
});
