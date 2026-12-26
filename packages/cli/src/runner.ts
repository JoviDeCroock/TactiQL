import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * How to run the project's installed `tactiql` with its package manager, in a form that never downloads
 * a package: the unscoped npm name `tactiql` belongs to an unrelated package, so plain `npx tactiql` where
 * `@tactiql/cli` is not installed would fetch and run it. `npx --no --` refuses ("npx canceled due to
 * missing packages"), as `pnpm exec`, `yarn` and `bunx --no-install` do. Found from the `packageManager`
 * field or the lockfile of the directory or one above it; npm's form otherwise.
 */
export function runner(directory: string): string {
  return formOf(packageManager(directory));
}

/** The command that adds a dependency to the package in `directory`, with its package manager: `pnpm add @tactiql/runtime`. */
export function installer(directory: string, name: string): string {
  switch (packageManager(directory)) {
    case 'pnpm':
      return `pnpm add ${name}`;
    case 'yarn':
      return `yarn add ${name}`;
    case 'bun':
      return `bun add ${name}`;
    default:
      return `npm install ${name}`;
  }
}

/** A path as an argument of a command to copy. */
export const shellWord = (path: string): string => (/^[\w./@-]+$/.test(path) ? path : JSON.stringify(path));

/** The command that runs a script of the package in `directory`: `npm run typecheck`. */
export const scriptRun = (directory: string, name: string): string => `${packageManager(directory)} run ${name}`;

function packageManager(directory: string): string {
  for (let dir = directory; ; dir = dirname(dir)) {
    const manager = packageManagerField(join(dir, 'package.json'));
    if (manager) return manager;
    if (existsSync(join(dir, 'pnpm-lock.yaml')) || existsSync(join(dir, 'pnpm-workspace.yaml'))) return 'pnpm';
    if (existsSync(join(dir, 'yarn.lock'))) return 'yarn';
    if (existsSync(join(dir, 'bun.lock')) || existsSync(join(dir, 'bun.lockb'))) return 'bun';
    if (existsSync(join(dir, 'package-lock.json'))) return 'npm';
    if (dirname(dir) === dir) return 'npm';
  }
}

/**
 * The package the generated module sits in (the nearest package.json above it) and the command
 * that installs `@tactiql/runtime` there, when that package does not list it: what TACTIQL1353 needs.
 */
export function runtimeInstall(generated: string): { directory: string; command: string } | undefined {
  for (let dir = dirname(generated); ; dir = dirname(dir)) {
    const manifest = join(dir, 'package.json');
    if (existsSync(manifest)) {
      try {
        const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as Record<string, Record<string, string> | undefined>;
        const listed = ['dependencies', 'devDependencies', 'peerDependencies'].some((field) => parsed[field]?.['@tactiql/runtime'] !== undefined);
        return listed ? undefined : { directory: dir, command: installer(dir, '@tactiql/runtime') };
      } catch {
        return undefined;
      }
    }
    if (dirname(dir) === dir) return undefined;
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
      return 'pnpm exec tactiql';
    case 'yarn':
      return 'yarn tactiql';
    case 'bun':
      return 'bunx --no-install tactiql';
    default:
      return 'npx --no -- tactiql';
  }
}

/** The commands of the CLI, and the `<command>` of its usage line. */
const COMMAND_NAMES = ['init', 'codegen', 'diff', 'check', 'print', 'why', 'transform', 'persist', 'at', 'usage', 'impact', 'lsp', 'agents', 'explain', '<command>'];

/**
 * A command named bare, `tactiql print X` or plain `npx tactiql print X`: not after a runner's own
 * form (`npx --no -- tactiql`, `pnpm exec tactiql`, `yarn tactiql`, `bunx --no-install tactiql`), nor
 * inside a name (`@tactiql/cli`, `tactiql.config.ts`), nor the subject of a sentence that names the tool
 * (the diff's title `tactiql diff against main …`, `tactiql check stopped on an error …`): none is a command to run.
 */
const BARE = new RegExp(`(?<![\\w@/.-]|exec |yarn |-- |install )(?:npx )?tactiql (?=(?:${COMMAND_NAMES.map((name) => name.replace(/[<>]/g, '\\$&')).join('|')})(?![\\w-])(?! (?:against|stopped) ))`, 'g');

/**
 * `text` with every command it names written as `form` runs it (`runner(directory)`), so what an agent
 * copies from the output runs in this project and never downloads a package: what the CLI prints
 * goes through it, the guide for agents included.
 */
export function runnable(text: string, form: string): string {
  return text.replace(BARE, `${form} `);
}
