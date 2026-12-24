/** Where a build writes the persisted operations: the configured file, the build's own, and the place in its output. */
import { isAbsolute, relative, resolve } from 'node:path';
import type { ResolvedConfig } from '../project/config.ts';
import type { BuildMode } from './options.ts';

/** See `BuildSession.manifestAsset`: `file` is the configured manifest. */
export function manifestAsset(file: string | undefined, directories: readonly (string | false | undefined)[]): string | undefined {
  if (!file) return undefined;
  for (const directory of directories) {
    if (!directory) continue;
    const path = relative(directory, file);
    if (path && !path.startsWith('..') && !isAbsolute(path)) return path.split('\\').join('/');
  }
  return undefined;
}

/** See `BuildSession.manifestOutputs`: `buildManifest` is the option of that name. */
export function manifestOutputs(config: ResolvedConfig, buildManifest: string | undefined, mode: BuildMode): string[] {
  const configured = config.persisted?.manifest;
  if (!configured) return [];
  const own = buildManifest && resolve(config.root, buildManifest);
  if (!own || own === configured) return [configured];
  return mode.production && !mode.serve ? [own, configured] : [own];
}
