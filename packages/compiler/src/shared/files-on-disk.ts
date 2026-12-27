/**
 * What a build session reads of files on disk: their text, what tells that one changed (`fileStamp`, a digest) and the
 * files of a package that was installed.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync, statSync, type Dirent, type Stats } from 'node:fs';
import { join } from 'node:path';
import { sourceText } from './source-text.ts';

/** A file the compiler reads code in. */
export const SOURCE = /\.[cm]?[jt]sx?$/;

export function digestText(text: string): string {
  return createHash('sha256').update(text).digest('base64');
}

export function statOf(file: string): Stats | undefined {
  try {
    return statSync(file);
  } catch {
    return undefined;
  }
}

/** A package's manifest and declaration and script files, for the checker to hear of. */
export function packageFiles(directory: string, depth = 0): string[] {
  const out: string[] = [];
  let entries: Dirent[];
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory() && entry.name !== 'node_modules' && depth < 3) out.push(...packageFiles(path, depth + 1));
    else if (entry.name === 'package.json' || SOURCE.test(entry.name)) out.push(path);
  }
  return out;
}

export function readText(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

/** A file's text as the checker holds it, without a byte order mark (see source-text.ts). */
export function plainText(file: string): string | undefined {
  const text = readText(file);
  return text === undefined ? undefined : sourceText(text);
}

export function realpath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * Which files a watcher should read again. Restoring a tree can keep the
 * modification times and sizes, even when a reader selects a different field.
 * A replacement changes the inode, an in-place edit the change time.
 */
export function fileStamp(file: string | Stats): string | undefined {
  const stat = typeof file === 'string' ? statOf(file) : file;
  return stat && `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

/**
 * What `find` finds in a file's text, found again only when the file's stamp is another: for package files, which
 * every compiler of a process and every project of a test run read anew though they stay as they are. The stamp is
 * taken before the text, so a write in between is found the next time. `find` must depend on the name and the text alone.
 */
export function foundOnce<T>(find: (file: string, text: string | undefined) => T): (file: string) => T {
  const known = new Map<string, { readonly stamp: string; readonly found: T }>();
  return (file) => {
    const stamp = fileStamp(file);
    const last = known.get(file);
    if (last && last.stamp === stamp) return last.found;
    const found = find(file, readText(file));
    if (stamp) known.set(file, { stamp, found });
    else known.delete(file);
    return found;
  };
}
