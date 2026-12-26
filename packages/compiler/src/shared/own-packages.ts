/**
 * Which files are TactiQL's own packages, by the package.json nearest to them.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { TACTIQL_PACKAGES } from '../project/config.ts';

/**
 * TactiQL's own packages (`TACTIQL_PACKAGES`) reached as files: through `paths` to the runtime's `src`, as a monorepo
 * app or a test of TactiQL compiles it, or through a workspace link, whose real path is the package's directory. A
 * file one of them publishes (its package.json's `files`) is the package's code, as its declarations under
 * `node_modules` are for an app that installs it: never a module of the project (`sourceFiles`), and a call into it is
 * a call into a package (`isExternalPath`). The rest of such a package (its tests and their fixtures, which TactiQL's
 * own tests compile as projects) is not published, and is a project's like any other file.
 */

/** A package.json: its directory, its file, its name, and the entries of its `files` (undefined: every file of it). */
export interface Manifest {
  dir: string;
  file: string;
  name: string;
  files: readonly string[] | undefined;
}

/** What TactiQL's own package publishes a file: its manifest and the entry of `files` the file is under. */
export interface Published {
  manifest: Manifest;
  /** The entry of `files`, or undefined when the package has none (every file is published). */
  entry: string | undefined;
}

/**
 * The package.json files read to answer `ownPackageOf`, by directory, and the answers by file. They are of the file
 * system, not of the program: `Compiler.bind` empties them with each snapshot, and a change of one reaches a running
 * compiler as a change of the project's options (`Compiler.manifestFiles`, which the build session watches).
 */
export class PackageManifests {
  private readonly byDir = new Map<string, Manifest | null>();
  private readonly byFile = new Map<string, Published | null>();

  clear(): void {
    this.byDir.clear();
    this.byFile.clear();
  }

  /** The nearest package.json above a directory, or null. */
  nearest(dir: string): Manifest | null {
    let found = this.byDir.get(dir);
    if (found !== undefined) return found;
    let text: string | undefined;
    try {
      text = readFileSync(join(dir, 'package.json'), 'utf8');
    } catch {
      text = undefined;
    }
    if (text === undefined) found = dirname(dir) === dir ? null : this.nearest(dirname(dir));
    else {
      let parsed: { name?: unknown; files?: unknown } = {};
      try {
        parsed = (JSON.parse(text) as typeof parsed | null) ?? {};
      } catch {
        parsed = {};
      }
      // A pattern in `files` (a glob, a negation) is read as publishing every file: the package's code is never taken for the project's.
      const files = Array.isArray(parsed.files) && parsed.files.every((entry) => typeof entry === 'string' && !/[*?[\]{}!]/.test(entry))
        ? (parsed.files as string[]).map((entry) => entry.replace(/^\.\//, '').replace(/\/+$/, ''))
        : undefined;
      found = { dir, file: join(dir, 'package.json'), name: typeof parsed.name === 'string' ? parsed.name : '', files };
    }
    this.byDir.set(dir, found);
    return found;
  }

  /** What TactiQL's own package publishes a file (see above), or null. A file under `node_modules` is a package's anyway. */
  publisherOf(path: string): Published | null {
    let found = this.byFile.get(path);
    if (found !== undefined) return found;
    found = null;
    const manifest = path.includes('/node_modules/') ? null : this.nearest(dirname(path));
    if (manifest && TACTIQL_PACKAGES.has(manifest.name)) {
      const inner = relative(manifest.dir, path).split(sep).join('/');
      if (!manifest.files) found = { manifest, entry: undefined };
      else {
        const entry = manifest.files.find((each) => inner === each || inner.startsWith(`${each}/`));
        if (entry !== undefined) found = { manifest, entry };
      }
    }
    this.byFile.set(path, found);
    return found;
  }
}

/** The one record of package.json files every compiler of the process reads through (see `PackageManifests`). */
export const MANIFESTS = new PackageManifests();

/** The name of TactiQL's own package that publishes a file reached as source, or undefined. */
export function ownPackageOf(path: string): string | undefined {
  return MANIFESTS.publisherOf(path)?.manifest.name;
}

/** Whether a file is published by one of TactiQL's own packages and reached outside `node_modules` (see above). */
export function isOwnPackagePath(path: string): boolean {
  return MANIFESTS.publisherOf(path) !== null;
}

/**
 * The package of TactiQL a declaration is in, however it is reached: installed (`node_modules/@tactiql/runtime/...`) or
 * as its published files (`ownPackageOf`). Undefined for anything else, a package of the `@tactiql` scope that is not
 * TactiQL's included.
 */
export function tactiqlPackageOf(path: string): string | undefined {
  const normal = path.replace(/\\/g, '/');
  // Only the last node_modules owns the file. Searching for it once also
  // avoids trying the entire suffix at each character of a project path.
  const modules = '/node_modules/';
  const index = normal.lastIndexOf(modules);
  if (index < 0) return ownPackageOf(normal);
  const installed = /^(@tactiql\/[^/]+)\//.exec(normal.slice(index + modules.length))?.[1];
  return installed && TACTIQL_PACKAGES.has(installed) ? installed : undefined;
}
