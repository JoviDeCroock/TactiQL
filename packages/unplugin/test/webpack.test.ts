/**
 * webpack's and Rspack's watch mode, with the plugin as an app adds it: a build, an edit of a
 * fragment's module, and the next build has the query that spreads it with the new field.
 * The watchers poll (see the Vite plugin's `watching.ts`); `os-events.test.ts` runs them on the
 * operating system's file events.
 */
import { rmSync } from 'node:fs';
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
});
