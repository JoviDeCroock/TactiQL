/**
 * The config and the compiler a command runs on: the config file found from the directory, and a compiler made for
 * the command (or taken from a pool) and closed after it.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { Compiler, loadConfig, SchemaModel, resetQuestionScope, type ResolvedConfig } from '@tactiql/compiler';
import { UsageError } from './errors.ts';
import { runner } from './runner.ts';
import { Context } from './context.ts';

const CONFIG_FILES = ['tactiql.config.ts', 'tactiql.config.mts', 'tactiql.config.mjs', 'tactiql.config.js', 'tactiql.config.json'];

export function configPath(context: Context, file: string | undefined): string {
  const path = file ? resolve(context.cwd, file) : CONFIG_FILES.map((name) => join(context.cwd, name)).find((candidate) => existsSync(candidate));
  if (!path) {
    // A monorepo root: the config is in an app's package, where `tactiql` is installed too.
    const below = configsBelow(context.cwd).map((directory) => relative(context.cwd, directory));
    const looked = `No tactiql config in ${context.cwd} (looked for ${CONFIG_FILES.join(', ')}).`;
    if (below.length) {
      throw new UsageError(
        `${looked} ${below.length === 1 ? 'The project below it is in' : 'Projects below it are in'} ${below.join(', ')}: run tactiql ` +
          `in ${below.length === 1 ? 'that package' : 'one of those packages'}, which has the config and depends on @tactiql/cli ` +
          `(cd ${below[0]} && ${runner(join(context.cwd, below[0]!))} ${context.command}), ` +
          `or pass --cwd ${below[0]}.`,
        'config',
      );
    }
    throw new UsageError(
      `${looked} Run tactiql in the package that has ` +
        'the config and depends on @tactiql/cli, or point at the config with --config <file> (paths in it resolve against ' +
        'its directory) or at its directory with --cwd <dir>. "tactiql init" creates one.',
      'config',
    );
  }
  if (!existsSync(path)) throw new UsageError(`The config file ${path} does not exist.`, 'config', path);
  return path;
}

export async function load(context: Context, file: string | undefined): Promise<ResolvedConfig> {
  const path = configPath(context, file);
  try {
    context.config = await loadConfig(context.cwd, path);
  } catch (error) {
    throw new UsageError((error as Error).message, 'config', path);
  }
  return context.config;
}

/** Directories below this one (not in dependencies or build output) that have a tactiql config, nearest first. */
function configsBelow(root: string, depth = 4): string[] {
  const found: string[] = [];
  let level = [root];
  for (let step = 0; step < depth && level.length && found.length < 10; step++) {
    const next: string[] = [];
    for (const directory of level) {
      let entries;
      try {
        entries = readdirSync(directory, { withFileTypes: true });
      } catch {
        continue;
      }
      if (directory !== root && entries.some((entry) => entry.isFile() && CONFIG_FILES.includes(entry.name))) found.push(directory);
      for (const entry of entries) {
        if (entry.isDirectory() && !entry.name.startsWith('.') && !['node_modules', 'dist', 'build', 'coverage', 'out'].includes(entry.name)) {
          next.push(join(directory, entry.name));
        }
      }
    }
    level = next.sort();
  }
  return found.slice(0, 10);
}

/**
 * Where commands get their compiler: one made for the command and closed after it, or,
 * for a process that runs many commands (the CLI's tests), one kept between them.
 */
export interface CompilerPool {
  take(config: ResolvedConfig): Promise<Compiler>;
  give(compiler: Compiler): void;
}

let compilerPool: CompilerPool | undefined;

/** Runs the commands that follow on compilers from a pool (undefined: a new one per command). */
export function useCompilerPool(pool: CompilerPool | undefined): void {
  compilerPool = pool;
}

export async function withCompiler<T>(context: Context, file: string | undefined, use: (compiler: Compiler) => T, schema?: SchemaModel): Promise<T> {
  const config = await load(context, file);
  let compiler: Compiler;
  try {
    compiler = compilerPool ? await compilerPool.take(config) : await Compiler.create(config, schema);
  } catch (error) {
    throw new UsageError((error as Error).message, 'config');
  }
  // Whether this command's questions needed the whole project (`scope` in --json).
  resetQuestionScope(compiler);
  try {
    return use(compiler);
  } finally {
    if (compilerPool) compilerPool.give(compiler);
    else compiler.close();
  }
}

/** Resolves module arguments, which must be part of the project. */
/** The modules given, each relative to the directory tactiql runs in or else to the project's root (the config's directory). */
export function modules(context: Context, compiler: Compiler, files: readonly string[]): string[] {
  return files.map((file) => {
    const here = resolve(context.cwd, file);
    const path = existsSync(here) ? here : resolve(compiler.config.root, file);
    if (!existsSync(path)) throw new UsageError(`${file}: no such file.`);
    if (!compiler.analyze(path)) throw new UsageError(`${file} is not a module of the TypeScript project ${context.display(compiler.config.tsconfig)}.`);
    return path;
  });
}
