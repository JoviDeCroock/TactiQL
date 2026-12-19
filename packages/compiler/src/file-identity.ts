/**
 * Which paths name one file. A bundler, an editor or a watcher can spell a file otherwise than the program knows it
 * by: in another case on a file system that ignores case (an import `./list` of `List.ts` resolves on macOS, and the
 * bundler hands the module over in the import's spelling), or through a symlinked directory (`/var` and `/private/var`
 * on macOS). The file system decides: two paths name one file when their real paths, each name in the case the disk
 * has it, are equal. Case is never folded on a guess: on a file system that tells case apart, `src/list.ts` and
 * `src/List.ts` are two files.
 */
import { realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const comparesWithoutCase = new Map<string, boolean>();

/** Whether a directory (a real path) finds a name in any case: asked of the file system, as TypeScript asks it. */
function ignoresCase(directory: string): boolean {
  let known = comparesWithoutCase.get(directory);
  if (known === undefined) {
    const swapped = [...directory].map((char) => (char === char.toLowerCase() ? char.toUpperCase() : char.toLowerCase())).join('');
    known = false;
    // A path with no letter in it says nothing: its names are compared as written.
    if (swapped !== directory) {
      try {
        known = realpathSync.native(swapped) === directory;
      } catch {
        // No directory by the swapped name: case counts.
      }
    }
    comparesWithoutCase.set(directory, known);
  }
  return known;
}

/**
 * What two spellings of one file share: the file's real path, each name in the case the disk has it. For a file not on
 * disk (deleted, or only in an overlay), its directory's, followed by its name as the directory compares names.
 */
export function fileIdentity(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    // Not on disk.
  }
  const directory = dirname(path);
  if (directory === path) return path;
  const real = fileIdentity(directory);
  const name = basename(path);
  return join(real, ignoresCase(real) ? name.toLowerCase() : name);
}

/** Whether two paths name one file (see `fileIdentity`). */
export function sameFile(a: string, b: string): boolean {
  return a === b || fileIdentity(a) === fileIdentity(b);
}

/** A program's file names, and the same by the letters of their base names in lower case: where to look for a spelling. */
export interface ProgramNames {
  readonly files: ReadonlySet<string>;
  readonly byLetters: ReadonlyMap<string, readonly string[]>;
}

export function programNamesOf(files: readonly string[]): ProgramNames {
  const byLetters = new Map<string, string[]>();
  for (const file of files) {
    const letters = basename(file).toLowerCase();
    const same = byLetters.get(letters);
    if (same) same.push(file);
    else byLetters.set(letters, [file]);
  }
  return { files: new Set(files), byLetters };
}

/**
 * Where a program's files are on disk, through the folders linked into the project (the tsconfig's `include` walks into
 * symlinked folders): each directory's real path asked of the file system once. Made again with each program.
 */
export class ProgramLinks {
  private readonly real = new Map<string, string>();
  private twins: Map<string, readonly string[]> | undefined;

  private readonly files: readonly string[];

  constructor(files: readonly string[]) {
    this.files = files;
  }

  /** A directory's real path, or the directory where it is not on disk. */
  realDirectory(directory: string): string {
    let real = this.real.get(directory);
    if (real === undefined) {
      try {
        real = realpathSync.native(directory);
      } catch {
        real = directory;
      }
      this.real.set(directory, real);
    }
    return real;
  }

  /** The path of a file in its directory's real path: where a bundler, which takes modules by their real paths, finds it. */
  onDisk(file: string): string {
    const directory = dirname(file);
    const real = this.realDirectory(directory);
    return real === directory ? file : join(real, basename(file));
  }

  /** The program's other names of a file: through a folder linked into the project twice, or linked and included as well. */
  twinsOf(file: string): readonly string[] {
    if (!this.twins) {
      const byDisk = new Map<string, string[]>();
      for (const each of this.files) {
        const disk = this.onDisk(each);
        const same = byDisk.get(disk);
        if (same) same.push(each);
        else byDisk.set(disk, [each]);
      }
      this.twins = new Map();
      for (const names of byDisk.values()) {
        if (names.length > 1) for (const name of names) this.twins.set(name, names.filter((other) => other !== name));
      }
    }
    return this.twins.get(file) ?? [];
  }
}
