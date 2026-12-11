/**
 * webpack's and Rspack's watch mode, with the plugin as an app adds it: a build, an edit of a
 * fragment's module, and the next build has the query that spreads it with the new field.
 * The watchers poll (see the Vite plugin's `watching.ts`); `os-events.test.ts` runs them on the
 * operating system's file events.
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { webpackWatch } from '../../vite-plugin/test/watching.ts';
import { compiler, DONE, editTodo, scratch, until, watch } from './webpack-project.ts';

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe.each(['webpack', 'rspack'] as const)('%s watch mode', (tool) => {
  it('builds again after an edit of a fragment, and that build has the field in the query that spreads it', { timeout: compileLimit(3) }, async () => {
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
  });

  // A keyed helper with no caller reads every field its key can name (NOGQL1343, a warning). Its one caller imports a
  // copy of its module, so the helper is compiled with no caller and told only of the module that imports it; the caller
  // coming back edits a file the helper was not told of. The helper is built again only because a module that searched
  // for its callers is built at every change (`SessionResult.watchesEveryFile`): before, its warning stayed.
  it('drops a keyed helper\'s warning when its one caller comes back from a copy of its module', { timeout: compileLimit(2) }, async () => {
    const { root, compiler: created } = compiler(tool, `${tool}-keyed-copy`);
    const file = (name: string) => join(root, 'src', name);
    const helper = "import type { Todo } from './graphql';\n\nexport const byKey = <K extends keyof Todo>(key: K) => (a: Todo, b: Todo) => String(a[key]).localeCompare(String(b[key]));\n";
    const caller = (from: string) => `import { startQuery } from './graphql';\nimport { byKey } from '${from}';\n\nexport const sorted = () => startQuery().todos({ limit: 3 }).sort(byKey('text'));\n`;
    // A key of Todo can name an object: unread by the caller, it is a field the helper's reads would select.
    writeFileSync(join(root, 'schema.graphql'), readFileSync(join(root, 'schema.graphql'), 'utf8').replace('  done: Boolean!\n', '  done: Boolean!\n  owner: User!\n'));
    writeFileSync(file('sort.ts'), helper);
    writeFileSync(file('sorted.ts'), caller('./sort'));
    writeFileSync(file('app.ts'), `import './sort';\nimport './sorted';\n${readFileSync(file('app.ts'), 'utf8')}`);
    const watching = watch(created, root, webpackWatch);
    const wide = () => /NOGQL1343/.test(watching.warnings.at(-1)!);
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
      expect(await until(() => !wide()), 'the helper with its caller back reads the field the caller names').toBe(true);
      expect(watching.errors).toEqual([]);
    } finally {
      await watching.close();
    }
  });
});
