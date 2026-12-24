/**
 * Writes the persisted-operations manifest.
 */
import { accessSync, chmodSync, constants, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * A server with the old file open can finish reading it. The next reader gets
 * the whole replacement. Each writer needs a separate file on the same volume,
 * including workers that share a process id.
 */
export function writeManifestFile(file: string, text: string): void {
  const prior = statSync(file, { throwIfNoEntry: false });
  if (prior?.isFile()) {
    if (readFileSync(file, 'utf8') === text) return;
    // Keep a deployment symlink and the target's permissions. Renaming over
    // a read-only file could otherwise succeed in a writable directory.
    file = realpathSync(file);
    accessSync(file, constants.W_OK);
  } else if (prior || lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) {
    // Let Node handle a pipe, a directory or a link whose target is not there.
    writeFileSync(file, text);
    return;
  }
  const parent = dirname(file);
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(join(parent, '.tactiql-'));
  try {
    const temporary = join(directory, 'manifest');
    writeFileSync(temporary, text, { mode: prior ? 0o600 : 0o666 });
    // The builder's umask applies to new files. Replacing an existing one
    // must keep its permission bits, including group access for deployment.
    if (prior) chmodSync(temporary, prior.mode & 0o777);
    renameSync(temporary, file);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
