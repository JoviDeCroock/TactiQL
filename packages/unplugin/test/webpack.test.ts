/**
 * webpack's and Rspack's watch mode, with the plugin as an app adds it: a build, an edit of a
 * fragment's module, and the next build has the query that spreads it with the new field.
 * The watchers poll (see the Vite plugin's `watching.ts`); `os-events.test.ts` runs them on the
 * operating system's file events.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { webpackWatch } from '../../vite-plugin/test/watching.ts';
import { compiler, DONE, editTodo, scratch, until, watch } from './webpack-project.ts';

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe.each(['webpack', 'rspack'] as const)('%s watch mode', (tool) => {
  it('keeps watching a broken schema without emitting uncompiled modules', { timeout: compileLimit(3) }, async () => {
    const { root, compiler: created } = compiler(tool, `${tool}-schema-retry`);
    const file = join(root, 'schema.graphql');
    const schema = readFileSync(file);
    const bundle = join(root, 'dist', 'main.js');
    writeFileSync(file, 'type Query {');
    const builds: { fatal?: string; error?: string }[] = [];
    const watching = created.watch(webpackWatch, (error, stats) => {
      builds.push(
        error
          ? { fatal: error.message }
          : stats?.hasErrors()
            ? { error: stats.toString({ all: false, errors: true }) }
            : {},
      );
    });
    const next = async (index: number) => {
      expect(await until(() => builds.length > index), JSON.stringify(builds)).toBe(true);
      expect(builds[index]!.fatal).toBeUndefined();
      return builds[index]!.error;
    };
    try {
      // The generated module does not exist until the first successful build.
      expect(await next(0)).toContain('Syntax Error');
      expect(existsSync(bundle)).toBe(false);
      writeFileSync(file, schema);
      expect(await next(1)).toBeUndefined();
      const original = readFileSync(bundle, 'utf8');
      expect(original).toContain('app_todoLinesQuery');
      writeFileSync(file, 'type Query {');
      expect(await next(2)).toContain('Syntax Error');
      expect(readFileSync(bundle, 'utf8')).toBe(original);
      writeFileSync(file, schema);
      expect(await next(3)).toBeUndefined();
      expect(readFileSync(bundle, 'utf8')).toContain('app_todoLinesQuery');
    } finally {
      await new Promise<void>((resolve) => watching.close(resolve));
    }
  });

  it(
    'builds again after an edit of a fragment, and that build has the field in the query that spreads it',
    { timeout: compileLimit(3) },
    async () => {
      const { root, compiler: created } = compiler(tool, `${tool}-watch`);
      const watching = watch(created, root, webpackWatch);
      try {
        expect(await until(() => watching.bundles.length > 0), watching.errors.join('\n')).toBe(true);
        expect(watching.errors).toEqual([]);
        expect(watching.bundles[0]).toContain('app_todoLinesQuery');
        expect(watching.bundles[0]).not.toMatch(DONE);
        const builds = watching.bundles.length;
        editTodo(root);
        expect(await until(() => watching.bundles.length > builds), watching.errors.join('\n')).toBe(true);
        // The first build after the edit has it.
        expect(watching.bundles[builds]).toMatch(DONE);
        expect(watching.errors).toEqual([]);
      } finally {
        await watching.close();
      }
    },
  );

  // A keyed helper with no caller reads every field its key can name (TACTIQL1343, a warning). Its one caller imports a
  // copy of its module, so the helper is compiled with no caller and told only of the module that imports it; the caller
  // coming back edits a file the helper was not told of. The helper is built again only because a module that searched
  // for its callers is built at every change (`SessionResult.watchesEveryFile`): before, its warning stayed.
  it(
    "drops a keyed helper's warning when its one caller comes back from a copy of its module",
    { timeout: compileLimit(2) },
    async () => {
      const { root, compiler: created } = compiler(tool, `${tool}-keyed-copy`);
      const file = (name: string) => join(root, 'src', name);
      const helper =
        "import type { Todo } from './graphql';\n\nexport const byKey = <K extends keyof Todo>(key: K) => (a: Todo, b: Todo) => String(a[key]).localeCompare(String(b[key]));\n";
      const caller = (from: string) =>
        `import { startQuery } from './graphql';\nimport { byKey } from '${from}';\n\nexport const sorted = () => startQuery().todos({ limit: 3 }).sort(byKey('text'));\n`;
      // A key of Todo can name an object: unread by the caller, it is a field the helper's reads would select.
      writeFileSync(
        join(root, 'schema.graphql'),
        readFileSync(join(root, 'schema.graphql'), 'utf8').replace(
          '  done: Boolean!\n',
          '  done: Boolean!\n  owner: User!\n',
        ),
      );
      writeFileSync(file('sort.ts'), helper);
      writeFileSync(file('sorted.ts'), caller('./sort'));
      writeFileSync(file('app.ts'), `import './sort';\nimport './sorted';\n${readFileSync(file('app.ts'), 'utf8')}`);
      const watching = watch(created, root, webpackWatch);
      const wide = () => /TACTIQL1343/.test(watching.warnings.at(-1)!);
      const next = async (edit: () => void) => {
        const builds = watching.bundles.length;
        edit();
        expect(await until(() => watching.bundles.length > builds), watching.errors.join('\n')).toBe(true);
      };
      try {
        expect(await until(() => watching.bundles.length > 0), watching.errors.join('\n')).toBe(true);
        expect({ errors: watching.errors, wide: wide() }).toEqual({ errors: [], wide: false });
        await next(() => {
          writeFileSync(file('sortCopy.ts'), helper);
          writeFileSync(file('sorted.ts'), caller('./sortCopy'));
        });
        expect(await until(wide), 'the helper without a caller reads every field a key names').toBe(true);
        await next(() => writeFileSync(file('sorted.ts'), caller('./sort')));
        expect(await until(() => !wide()), 'the helper with its caller back reads the field the caller names').toBe(
          true,
        );
        expect(watching.errors).toEqual([]);
      } finally {
        await watching.close();
      }
    },
  );

  // A read whose arguments are checked at run time (`verify`, on in next dev) names its fragment in the module's code,
  // though the module runs no operation. A file of the module's base name in another directory gives that name its
  // directory (`title` becomes `sized_title`), and the file going takes it away: the module is built again only because
  // a module whose code holds a module's name is built at every change (`SessionResult.watchesEveryFile`). Before, it
  // kept the old name, which the query that spreads its fragment no longer has.
  it(
    "renames the fragment a checked read names when a file of its module's name comes in another directory, and when it goes",
    { timeout: compileLimit(2) },
    async () => {
      const { root, compiler: created } = compiler(tool, `${tool}-namesake`, { verify: true });
      const file = (name: string) => join(root, 'src', name);
      writeFileSync(
        join(root, 'schema.graphql'),
        readFileSync(join(root, 'schema.graphql'), 'utf8').replace(
          '  done: Boolean!\n',
          '  done: Boolean!\n  title(size: Int!): String!\n',
        ),
      );
      mkdirSync(file('sized'));
      mkdirSync(file('other'));
      // A size a class holds, which can change at run time: the read is checked against the query's arguments.
      writeFileSync(
        file('sized/title.ts'),
        "import type { Todo } from '../graphql';\n\nexport class Sizes {\n  static size = 40;\n}\nexport function sizedTitle(todo: Todo) {\n  return todo.title({ size: Sizes.size });\n}\n",
      );
      writeFileSync(
        file('titles.ts'),
        "import { startQuery } from './graphql';\nimport { sizedTitle } from './sized/title';\n\nexport const titles = () => startQuery().todos({ limit: 1 }).map((todo) => sizedTitle(todo));\n",
      );
      writeFileSync(file('app.ts'), `import './titles';\n${readFileSync(file('app.ts'), 'utf8')}`);
      const watching = watch(created, root, webpackWatch);
      // The fragment the checked read names, and the one the query spreads.
      const names = () => ({
        read: /\[\s*\[\s*["'](\w+)_sizedTitle_todo["']/.exec(watching.bundles.at(-1)!)?.[1],
        spread: /\.\.\.(\w+)_sizedTitle_todo\b/.exec(watching.bundles.at(-1)!)?.[1],
      });
      // webpack hears of no file outside its graph: an edit of the entry starts the build that catches up with it.
      const next = async (edit: () => void) => {
        const builds = watching.bundles.length;
        edit();
        writeFileSync(file('app.ts'), `${readFileSync(file('app.ts'), 'utf8')}// ${builds}\n`);
        expect(await until(() => watching.bundles.length > builds), watching.errors.join('\n')).toBe(true);
      };
      try {
        expect(await until(() => watching.bundles.length > 0), watching.errors.join('\n')).toBe(true);
        expect({ errors: watching.errors, names: names() }).toEqual({
          errors: [],
          names: { read: 'title', spread: 'title' },
        });
        await next(() => writeFileSync(file('other/title.ts'), 'export const title = 1;\n'));
        expect(names()).toEqual({ read: 'sized_title', spread: 'sized_title' });
        await next(() => rmSync(file('other/title.ts')));
        expect(names()).toEqual({ read: 'title', spread: 'title' });
        expect(watching.errors).toEqual([]);
      } finally {
        await watching.close();
      }
    },
  );
});
