/**
 * The project's files as the file system has them now. A module's document holds what other
 * modules read, so a file created in the project (a new route, a new reader of a definition)
 * or deleted from it changes modules that were compiled before: the compiler must be told,
 * and the bundler must compile those modules again. Turbopack's workers share no memory, and
 * webpack's watcher only reports the files a build read, so each looks for itself: every
 * look stats the project's directories and reads again only those whose modification time
 * changed (a file created, deleted or renamed in a directory changes it).
 */
import { readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { BuildSession } from '@tactiql/compiler';

const SOURCE = /\.[cm]?[jt]sx?$/;
const DECLARATION = /\.d\.[cm]?ts$/;

/** A file change, as `BuildSession.changed` takes it. */
export interface FileChange {
  file: string;
  event: 'create' | 'update' | 'delete';
}

interface Directory {
  mtime: number | undefined;
  /** Source files directly in it, by name. */
  files: Set<string>;
  /** Directories directly in it, by path. */
  directories: Set<string>;
}

/** Build output, caches and dependencies: nothing there is a module the project writes. */
const skipped = (name: string) => name.startsWith('.') || name === 'node_modules';

function mtime(path: string): number | undefined {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
}

export class ProjectFiles {
  /**
   * The directories the project's modules are in: the topmost directory of each, under the
   * config's root (`src`, `app`, ...). Modules directly in the root are files the session
   * knows; a directory starting with a dot (`.next`) is build output.
   */
  readonly roots: readonly string[];
  private readonly listing = new Map<string, Directory>();

  constructor(session: BuildSession) {
    const root = session.config.root;
    const roots = new Set<string>();
    for (const file of session.compiler?.sourceFiles() ?? []) {
      const path = relative(root, file);
      if (path.startsWith('..') || isAbsolute(path)) continue;
      const [first, ...rest] = path.split(sep);
      if (first && rest.length && !skipped(first)) roots.add(join(root, first));
    }
    this.roots = [...roots].sort();
    for (const directory of this.roots) this.look(directory, undefined);
  }

  /** The source files created in or deleted from the project's directories since the last look. */
  changes(): FileChange[] {
    const changes: FileChange[] = [];
    for (const directory of this.roots) this.look(directory, changes);
    return changes;
  }

  /** Looks at a directory and those in it; `changes` undefined records what is there without reporting it. */
  private look(path: string, changes: FileChange[] | undefined): void {
    const now = mtime(path);
    let directory = this.listing.get(path);
    if (now === undefined) {
      if (directory) this.forget(path, changes);
      return;
    }
    if (!directory) this.listing.set(path, (directory = { mtime: undefined, files: new Set(), directories: new Set() }));
    if (directory.mtime !== now) {
      directory.mtime = now;
      const files = new Set<string>();
      const directories = new Set<string>();
      let entries: import('node:fs').Dirent[] = [];
      try {
        entries = readdirSync(path, { withFileTypes: true });
      } catch {}
      for (const entry of entries) {
        if (skipped(entry.name)) continue;
        if (entry.isDirectory()) directories.add(join(path, entry.name));
        else if (SOURCE.test(entry.name) && !DECLARATION.test(entry.name)) files.add(entry.name);
      }
      for (const name of files) if (!directory.files.has(name)) changes?.push({ file: join(path, name), event: 'create' });
      for (const name of directory.files) if (!files.has(name)) changes?.push({ file: join(path, name), event: 'delete' });
      for (const gone of directory.directories) if (!directories.has(gone)) this.forget(gone, changes);
      directory.files = files;
      directory.directories = directories;
    }
    // A change deep down changes only the directory it is in: every directory is looked at.
    for (const child of directory.directories) this.look(child, changes);
  }

  /** A directory that is gone: each source file that was in it is deleted. */
  private forget(path: string, changes: FileChange[] | undefined): void {
    const directory = this.listing.get(path);
    if (!directory) return;
    this.listing.delete(path);
    for (const name of directory.files) changes?.push({ file: join(path, name), event: 'delete' });
    for (const child of directory.directories) this.forget(child, changes);
  }
}

const projects = new WeakMap<NonNullable<BuildSession['compiler']>, ProjectFiles>();

/** A config edit can replace the compiler and the directories it reads. */
export function projectFiles(session: BuildSession): ProjectFiles {
  const compiler = session.compiler!;
  let project = projects.get(compiler);
  if (!project) projects.set(compiler, (project = new ProjectFiles(session)));
  return project;
}
