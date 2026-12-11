import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * How to run the project's installed `nogql` with its package manager, in a form that never downloads
 * a package: the unscoped npm name `nogql` belongs to an unrelated package, so plain `npx nogql` where
 * `@nogql/cli` is not installed would fetch and run it. `npx --no --` refuses ("npx canceled due to
 * missing packages"), as `pnpm exec`, `yarn` and `bunx --no-install` do. Found from the `packageManager`
 * field or the lockfile of the directory or one above it; npm's form otherwise.
 */
export function runner(directory: string): string {
  for (let dir = directory; ; dir = dirname(dir)) {
    const manager = packageManagerField(join(dir, 'package.json'));
    if (manager) return formOf(manager);
    if (existsSync(join(dir, 'pnpm-lock.yaml')) || existsSync(join(dir, 'pnpm-workspace.yaml'))) return formOf('pnpm');
    if (existsSync(join(dir, 'yarn.lock'))) return formOf('yarn');
    if (existsSync(join(dir, 'bun.lock')) || existsSync(join(dir, 'bun.lockb'))) return formOf('bun');
    if (existsSync(join(dir, 'package-lock.json'))) return formOf('npm');
    if (dirname(dir) === dir) return formOf('npm');
  }
}

function packageManagerField(file: string): string | undefined {
  try {
    const field = (JSON.parse(readFileSync(file, 'utf8')) as { packageManager?: unknown }).packageManager;
    return typeof field === 'string' ? field.split('@')[0] : undefined;
  } catch {
    return undefined;
  }
}

function formOf(manager: string): string {
  switch (manager) {
    case 'pnpm':
      return 'pnpm exec nogql';
    case 'yarn':
      return 'yarn nogql';
    case 'bun':
      return 'bunx --no-install nogql';
    default:
      return 'npx --no -- nogql';
  }
}
