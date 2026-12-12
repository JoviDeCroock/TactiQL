import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * What the generated module imports from @tactiql/runtime, declared: a project a compiler test writes
 * copies it into its src, so the runtime resolves there without a build (else TACTIQL1353).
 */
export const runtimeStub = join(here, 'fixtures', 'app', 'src', 'runtime.d.ts');

/** Links the built runtime into a project outside the repository, as an app installs it. */
export function linkRuntime(root: string): void {
  const link = join(root, 'node_modules', '@tactiql', 'runtime');
  if (existsSync(link)) return;
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(join(here, '..', '..', 'runtime'), link, 'dir');
}
