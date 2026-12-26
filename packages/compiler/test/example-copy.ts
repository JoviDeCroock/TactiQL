/**
 * A copy of an example project, for a test that edits it or compiles it under other settings. What
 * builds and other tests write into the example while this one copies is left out: they create and
 * remove directories there (`.tactiql/snippets-*` of the docs' snippets, a Next build's `.next`),
 * and a directory removed while the copy walks it fails the copy with ENOENT.
 */
import { createHash } from 'node:crypto';
import { cpSync, readdirSync, readFileSync, statSync, symlinkSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** Left out of a copy: the packages (linked instead) and what builds, tests and earlier runs write. */
export const LEFT_OUT: ReadonlySet<string> = new Set([
  'node_modules',
  '.next',
  '.tactiql',
  'dist',
  'tactiql-fixtures',
  'tactiql-screens',
]);

/** Copies the project at `from` to `root`, its `node_modules` a link to the one of `packages` (the project's own by default). */
export function copyExample(from: string, root: string, packages = from): string {
  cpSync(from, root, {
    recursive: true,
    filter: (path) =>
      !relative(from, path)
        .split(sep)
        .some((part) => LEFT_OUT.has(part)),
  });
  symlinkSync(join(packages, 'node_modules'), join(root, 'node_modules'));
  return root;
}

/** Every file under the root but node_modules, with a hash of its bytes and its modification time. */
export function contents(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.name === 'node_modules') continue;
      if (entry.isDirectory()) walk(path);
      else
        out[path.slice(root.length)] =
          `${createHash('sha256').update(readFileSync(path)).digest('hex')} ${statSync(path).mtimeMs}`;
    }
  };
  walk(root);
  return out;
}
