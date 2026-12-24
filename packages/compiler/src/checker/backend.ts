/**
 * The compiler runs on top of the TypeScript 7 native checker API. Both `typescript`
 * (tsgo) and `tsrs` (the Rust port) ship the same JavaScript API surface, so the
 * backend is just a package whose `sync`, `ast`, `fs` and `ast/scanner` entries are loaded at runtime.
 */
// These specifiers also appear in the declarations an app reads through defineConfig.
// tsrs ships with the compiler even when the app's TypeScript predates the native API.
import type * as Sync from 'tsrs/sync';
import type * as Ast from 'tsrs/ast';
import type * as Fs from 'tsrs/fs';
import type * as Scanner from 'tsrs/ast/scanner';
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

/** The checker's process: its pid, and a promise that settles once it has ended. */
export interface CheckerProcess {
  readonly pid: number | undefined;
  readonly exited: Promise<void>;
}

/** The channel to the checker's process, as both backends' synchronous API keep it. */
export type CheckerTransport = Partial<Record<'requestSync' | 'requestBinarySync', (...args: unknown[]) => unknown>> & {
  child?: { exitCode: number | null; signalCode: string | null; pid?: number | undefined; once?(event: 'exit', listener: () => void): unknown };
};

/**
 * The channel an API talks to its checker on. Neither backend's API says it in its types: both
 * keep it as `client.transport`, a child process they started (`child`). Undefined if not there.
 */
export function transportOf(api: Sync.API): CheckerTransport | undefined {
  return (api as unknown as { client?: { transport?: CheckerTransport } }).client?.transport;
}

/** The checker process of an API's channel, watched from now on (its exit is seen when the event loop runs). */
export function checkerProcessOf(transport: CheckerTransport | undefined): CheckerProcess | undefined {
  const child = transport?.child;
  if (!child) return undefined;
  const exited = child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve()
    : new Promise<void>((resolve) => child.once?.('exit', () => resolve()));
  return { pid: child.pid, exited };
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
