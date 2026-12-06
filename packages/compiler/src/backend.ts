/**
 * The compiler runs on top of the TypeScript 7 native checker API. Both `typescript`
 * (tsgo) and `tsrs` (the Rust port) ship the same JavaScript API surface, so the
 * backend is just a module specifier prefix that gets loaded at runtime.
 */
import type * as Sync from 'typescript/sync';
import type * as Ast from 'typescript/ast';
import type * as Fs from 'typescript/fs';

export type { Sync, Ast };

export type BackendName = 'typescript' | 'tsrs';

export interface Backend {
  readonly name: BackendName;
  readonly sync: typeof Sync;
  readonly ast: typeof Ast;
  readonly fs: typeof Fs;
}

async function tryLoad(name: BackendName): Promise<Backend | undefined> {
  try {
    const [sync, ast, fs] = await Promise.all([
      import(`${name}/sync`),
      import(`${name}/ast`),
      import(`${name}/fs`),
    ]);
    return { name, sync, ast, fs };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_MODULE_NOT_FOUND' ||
        (error as NodeJS.ErrnoException).code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') {
      return undefined;
    }
    throw error;
  }
}

export async function loadBackend(preferred?: BackendName): Promise<Backend> {
  const order: BackendName[] = preferred ? [preferred] : ['typescript', 'tsrs'];
  for (const name of order) {
    const backend = await tryLoad(name);
    if (backend) return backend;
  }
  throw new Error(
    preferred
      ? `nogql: could not load the "${preferred}" backend. Install "${preferred}" (>= 7.1) in your project.`
      : 'nogql: no type-checker backend found. Install "typescript" (>= 7.1) or "tsrs".',
  );
}
