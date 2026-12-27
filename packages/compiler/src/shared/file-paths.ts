/**
 * Questions to a path that an editor, a bundler or Node.js gave: on Windows its separator is a backslash, while the
 * checker writes `/` everywhere. Paths of the program's own files need none of this.
 */

/** Whether a file is under a `node_modules` directory: a dependency's. */
export const inNodeModules = (path: string): boolean => /[\\/]node_modules[\\/]/.test(path);

/** Whether a file is below a directory, each written with either separator. */
export function isBelow(directory: string, path: string): boolean {
  const parent = directory.replace(/\\/g, '/');
  return path.replace(/\\/g, '/').startsWith(parent.endsWith('/') ? parent : `${parent}/`);
}
