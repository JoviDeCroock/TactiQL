import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * What the generated module imports from @tactiql/runtime, declared: a project a compiler test writes
 * copies it into its src, so the runtime resolves there without a build (else TACTIQL1353).
 */
export const runtimeStub = join(here, 'fixtures', 'app', 'src', 'runtime.d.ts');

/** Copies the project `fixtures/<name>` to `root`, without the modules a compile generated in it. */
export function copyFixture(name: string, root: string): void {
  const fixture = join(here, 'fixtures', name);
  cpSync(fixture, root, { recursive: true, filter: (path) => !basename(path).startsWith('graphql.') });
  copyTaken(fixture, root);
}

/** Gives a copy of a fixture project what its tsconfig.json takes from `fixtures/app`: the compiler options, the stubs. */
export function copyTaken(fixture: string, root: string): void {
  const config = JSON.parse(readFileSync(join(fixture, 'tsconfig.json'), 'utf8'));
  if (!config.extends) return;
  cpSync(join(fixture, config.extends), join(root, 'tsconfig.json'));
  for (const path of config.include.slice(1)) cpSync(join(fixture, path), join(root, 'src', basename(path)));
}

/** Links the built runtime into a project outside the repository, as an app installs it. */
export function linkRuntime(root: string): void {
  const link = join(root, 'node_modules', '@tactiql', 'runtime');
  if (existsSync(link)) return;
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(join(here, '..', '..', 'runtime'), link, 'dir');
}

/**
 * Installs the built runtime into a project as npm does: its files copied under node_modules (so its declarations are
 * a package's by their path), the packages it imports linked beside it.
 */
export function copyRuntime(root: string): void {
  const runtime = join(here, '..', '..', 'runtime');
  const target = join(root, 'node_modules', '@tactiql', 'runtime');
  if (existsSync(target)) return;
  mkdirSync(target, { recursive: true });
  for (const name of ['package.json', 'dist']) cpSync(join(runtime, name), join(target, name), { recursive: true });
  const installed = join(runtime, 'node_modules');
  const names = readdirSync(installed)
    .filter((name) => !name.startsWith('.'))
    .flatMap((name) =>
      name.startsWith('@') ? readdirSync(join(installed, name)).map((inner) => `${name}/${inner}`) : [name],
    );
  for (const name of names) {
    const link = join(root, 'node_modules', name);
    if (existsSync(link)) continue;
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(join(installed, name), link, 'dir');
  }
}
