/**
 * The compiler runs on top of the TypeScript 7 native checker API. Both `typescript`
 * (tsgo) and `tsrs` (the Rust port) ship the same JavaScript API surface, so the
 * backend is just a package whose `sync`, `ast`, `fs` and `ast/scanner` entries are loaded at runtime.
 */
import type * as Sync from 'typescript/sync';
import type * as Ast from 'typescript/ast';
import type * as Fs from 'typescript/fs';
import type * as Scanner from 'typescript/ast/scanner';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { watchTextReads } from './text-reads.ts';

export type { Sync, Ast, Scanner };

export type BackendName = 'typescript' | 'tsrs';

export interface Backend {
  readonly name: BackendName;
  readonly sync: typeof Sync;
  readonly ast: typeof Ast;
  readonly fs: typeof Fs;
  /** Its scanner: tokens of a module the program does not hold (compiled-entries.ts). */
  readonly scanner: typeof Scanner;
}

interface Found {
  /** The package's own `package.json` version, when it could be read. */
  version: string | undefined;
  /** Its `sync`, `ast` and `fs` entries, or undefined when it has no TypeScript 7 API (`typescript` 5.x). */
  load: (() => Promise<Backend>) | undefined;
}

const ENTRIES = ['sync', 'ast', 'fs', 'ast/scanner'] as const;

/** A checker package as `from` resolves it: the project's root (pnpm's strict layout finds it too), or this package. */
function find(name: BackendName, from: string): Found | undefined {
  const require = createRequire(from);
  let version: string | undefined;
  try {
    version = (require(`${name}/package.json`) as { version?: string }).version;
  } catch {
    return undefined;
  }
  let paths: string[];
  try {
    paths = ENTRIES.map((entry) => require.resolve(`${name}/${entry}`));
  } catch {
    return { version, load: undefined };
  }
  return {
    version,
    load: async () => {
      const [sync, ast, fs, scanner] = await Promise.all(paths.map((path) => import(pathToFileURL(path).href)));
      // Every node and source file the checker hands out is a read of that file's text (see text-reads.ts).
      watchTextReads(sync);
      return { name, sync, ast, fs, scanner };
    },
  };
}

/** `typescript` 7.1 or newer (a release candidate of 7.1 counts). */
export function hasCheckerApi(version: string | undefined): boolean {
  const match = version?.match(/^(\d+)\.(\d+)/);
  return !!match && (Number(match[1]) > 7 || (Number(match[1]) === 7 && Number(match[2]) >= 1));
}

/**
 * The type checker the compiler runs on. Without `backend` in the config: the project's
 * `typescript` when it is 7.1 or newer (the one its own `tsc` is), else the project's `tsrs`,
 * else `tsrs` that @tactiql/compiler depends on. An app on TypeScript 5 keeps its TypeScript
 * and its `tsc`: the compiler checks its modules with its own checker. `self` is where this
 * package resolves its own dependencies from (a test points it elsewhere).
 */
export async function loadBackend(preferred?: BackendName, root: string = process.cwd(), self: string = import.meta.url): Promise<Backend> {
  const project = join(root, 'package.json');
  const typescript = (from: string) => {
    const found = find('typescript', from);
    return found?.load && hasCheckerApi(found.version) ? found : undefined;
  };
  // A project that has its own `typescript` chose it: below 7.1, the compiler runs on tsrs, not on another TypeScript.
  const installed = find('typescript', project)?.version;
  if (preferred === 'typescript') {
    // Asked for by name: the project's, else one this package resolves (a workspace's).
    const found = typescript(project) ?? typescript(self);
    if (found) return found.load!();
    throw new Error(
      installed
        ? `tactiql: backend 'typescript' needs typescript 7.1 or newer, and this project has typescript ${installed}. ` +
          'Remove "backend" from the config: the compiler then runs on tsrs, which @tactiql/compiler brings, and the project keeps its TypeScript.'
        : `tactiql: backend 'typescript' needs typescript 7.1 or newer in the project (npm install -D typescript@rc), or remove "backend" from the config to run on tsrs, which @tactiql/compiler brings.`,
    );
  }
  const candidates = preferred === 'tsrs'
    ? [find('tsrs', project), find('tsrs', self)]
    : [
        typescript(project),
        find('tsrs', project),
        installed ? undefined : typescript(self),
        find('tsrs', self),
      ];
  for (const found of candidates) {
    if (found?.load) return found.load();
  }
  throw new Error(
    'tactiql: no type checker found. @tactiql/compiler depends on "tsrs" and it is not installed (an install that skipped ' +
      'optional dependencies leaves out its binary for this platform?): reinstall @tactiql/compiler, or install "typescript" 7.1 or newer in the project.',
  );
}
