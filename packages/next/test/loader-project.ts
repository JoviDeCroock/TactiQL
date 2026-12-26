/** The loader as webpack and Turbopack call it, on a copy of the Vite plugin's test project. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import tactiqlLoader, { type LoaderOptions } from '../src/loader.ts';
import { linkRuntime } from '../../compiler/test/projectRuntime.ts';
import { fixtureProject } from '../../vite-plugin/test/fixture-project.ts';

// Sessions in this process, where the test sees them: the shared compiler process has its own test (shared-compiler.test.ts).
process.env.TACTIQL_NEXT_SHARED_COMPILER = '0';

export function project(scratch: string, name: string): string {
  const root = fixtureProject(join(scratch, name));
  linkRuntime(root);
  return root;
}

/** Runs the loader on a module: its code or the error it fails with, and what it told the bundler to watch. */
export function load(
  options: LoaderOptions,
  file: string,
  mode: 'development' | 'production' = 'development',
): Promise<{ code?: string; error?: string; files: string[]; directories: string[]; warnings: string[] }> {
  const files: string[] = [];
  const directories: string[] = [];
  const warnings: string[] = [];
  return new Promise((resolve) => {
    tactiqlLoader.call(
      {
        resourcePath: file,
        mode,
        getOptions: () => options,
        async: () => (error, code) =>
          resolve({
            ...(error ? { error: error.message } : { code: code! }),
            files: [...new Set(files)].sort(),
            directories: [...new Set(directories)].sort(),
            warnings,
          }),
        addDependency: (dependency) => void files.push(dependency),
        addContextDependency: (directory) => void directories.push(directory),
        emitWarning: (warning) => void warnings.push(warning.message),
      },
      readFileSync(file, 'utf8'),
    );
  });
}

/** Runs the loader on every module of the project, or on `files`. */
export async function compile(
  options: LoaderOptions,
  mode: 'development' | 'production' = 'development',
  files = readdirSync(join(options.root, 'src'))
    .filter((name) => name.endsWith('.ts') && !name.includes('.spec.'))
    .map((name) => join(options.root, 'src', name)),
): Promise<void> {
  for (const file of files) {
    const { error } = await load(options, file, mode);
    if (error !== undefined) throw new Error(error);
  }
}

export const config = { schema: 'schema.graphql', snapshot: true };

/** The operations snapshot of a project, if it was written. */
export function snapshot(root: string): string | undefined {
  const file = join(root, 'tactiql.operations.graphql');
  return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
}

// For a snapshot that must not be written: the session writes 300 ms after its last compile (scheduleSnapshot's
// delay), so 800 ms covers the timer and the write on a quiet machine; a stall only delays a write, so it can make
// such a check pass, never fail a right answer. A write that must come is looked for with lookUntil instead.
export const settle = () => new Promise((resolve) => setTimeout(resolve, 800));
