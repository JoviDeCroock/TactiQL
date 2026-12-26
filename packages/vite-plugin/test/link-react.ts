import { mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const installed = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'runtime', 'node_modules');

/** Links React into a project from the runtime's dependencies. */
export function linkReact(root: string): void {
  mkdirSync(join(root, 'node_modules', '@types'), { recursive: true });
  for (const name of ['react', 'react-dom', '@types/react', '@types/react-dom'])
    symlinkSync(realpathSync(join(installed, name)), join(root, 'node_modules', name), 'dir');
}
