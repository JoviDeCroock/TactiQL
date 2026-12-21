/**
 * A copy of a project for a test that writes beside its sources: a module the project's own
 * config has to see (`src/...`) is written into the copy, never into the tracked example, which
 * other test files compile at the same time (a walk of its `src` that meets a file another test
 * removes fails with ENOENT). The copy's packages are the project's, linked.
 */
import { cpSync, symlinkSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** Left out of a copy: the packages (linked instead) and what builds and earlier runs wrote. */
const LEFT_OUT = new Set(['node_modules', '.next', '.tactiql', 'dist', 'tactiql-fixtures', 'tactiql-screens']);

/** Copies the project at `from` to `root`, its `node_modules` a link to the one of `packages` (the project's own unless it has none). */
export function copyProject(from: string, root: string, packages = from): string {
  cpSync(from, root, { recursive: true, filter: (path) => !relative(from, path).split(sep).some((part) => LEFT_OUT.has(part)) });
  symlinkSync(join(packages, 'node_modules'), join(root, 'node_modules'));
  return root;
}
