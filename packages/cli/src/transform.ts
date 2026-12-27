import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path, { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { inNodeModules, stripsDocuments, type Compiler, type Diagnostic, type LinkedOperation } from '@tactiql/compiler';
import { UsageError } from './errors.ts';
import type { Context } from './index.ts';

export interface TransformOptions {
  outDir: string | undefined;
  stdout: boolean;
  verify: boolean;
}

interface Output {
  /** The module, relative to the project root (a shared package's outside it starts with `..`). */
  file: string;
  /** Where it is written under the out dir: relative to the root, or to the directory above it and every module outside it. */
  path: string;
  /** What it compiled to, or the module as it is when there was nothing to compile. */
  code: string;
  /** The source map of a compiled module. */
  map: string | undefined;
  compiled: boolean;
  /** Other files its output is computed from: transform it again when one changes. */
  dependencies: readonly string[];
  /**
   * Modules whose output its reads, or those of a module importing it, are part of: also
   * those that do not list it yet.
   */
  dependents: readonly string[];
}

const DECLARATION = /\.d\.[cm]?ts$/;

/** Compiled TypeScript reads response keys its types do not name: type-check the sources, not this. */
const NO_CHECK = '// @ts-nocheck: compiled by tactiql; type-check the sources instead\n';

/**
 * `tactiql transform`: compiles modules the way the bundler plugins do, for build systems
 * without a plugin API. Writes nothing when a module has errors.
 */
export function transform(context: Context, compiler: Compiler, args: readonly string[], options: TransformOptions): number {
  if (!options.outDir === !options.stdout) throw new UsageError('Pass --out-dir <dir> to write the compiled modules, or --stdout with one file to print it.');
  if (options.stdout && args.length !== 1) throw new UsageError('--stdout prints one module: pass exactly one file.');
  const { config } = compiler;
  const root = config.root;
  /** A declaration file of the project's own: under the root, not in node_modules. */
  const ownDeclaration = (file: string) => {
    const path = relative(root, file);
    return !path.startsWith('..') && !isAbsolute(path) && !inNodeModules(`/${path}`);
  };
  const files = args.length
    ? args.map((file) => {
        const path = resolve(context.cwd, file);
        if (!existsSync(path)) throw new UsageError(`${file}: no such file.`);
        if (DECLARATION.test(path) && !ownDeclaration(path)) {
          throw new UsageError(`${file} is a declaration file of a package or outside the project root: tactiql transform writes the project's own files, and the package's declarations come with it where it is installed.`);
        }
        if (!compiler.analyze(path)) throw new UsageError(`${file} is not a module of the TypeScript project ${context.display(config.tsconfig)}.`);
        return path;
      })
    // The whole project: its modules and the generated schema module, those of a package it shares as source outside
    // the root included (a monorepo's, through tsconfig paths or a workspace link), not those of installed packages.
    // Its own declaration files (`src/vite-env.d.ts`, a `declare module '*.css'`), which tsc over the out dir needs; not
    // those outside the root: a linked package's (a workspace's @tactiql/runtime, whose real path is outside node_modules).
    : compiler.projectFiles().filter((file) => !inNodeModules(file) && (!DECLARATION.test(file) || ownDeclaration(file)) && existsSync(file));
  // The root is where the config lives, not a fence: a module of the project outside it (a monorepo's shared
  // package) is written by its path from the directory above both, as tsc's outDir does without a rootDir.
  const base = files.reduce((above, file) => commonDirectory(above, dirname(file)), root);

  const production = process.env.NODE_ENV === 'production';
  const strip = stripsDocuments(config, { serve: false, production });
  const diagnostics: Diagnostic[] = [];
  const operations: LinkedOperation[] = [];
  const outputs: Output[] = [];
  for (const file of files) {
    const code = readFileSync(file, 'utf8');
    const result = DECLARATION.test(file) || file === config.output ? undefined : compiler.transform(file, code, { verify: options.verify, guard: !production, stripDocuments: strip });
    diagnostics.push(...(result?.diagnostics ?? []));
    operations.push(...(result?.operations ?? []));
    const path = relative(base, file);
    const shown = relative(root, file);
    // What the bundler plugins follow too (see `Compiler.dependencyOf` and `affectedBy`).
    const dependencies = result?.dependencies ?? [];
    const dependents = result ? compiler.affectedBy([file]) : [];
    if (result?.code === undefined) {
      outputs.push({ file: shown, path, code, map: undefined, compiled: false, dependencies, dependents });
      continue;
    }
    const typescript = /\.[cm]?tsx?$/.test(file);
    const map = result.map!;
    // The sources as seen from where the map is written, next to the module.
    const at = options.outDir ? join(resolve(context.cwd, options.outDir), path) : file;
    map.sources = [relative(dirname(at), file).split('\\').join('/')];
    map.file = basename(at);
    // The line in front shifts the generated lines by one.
    if (typescript) map.mappings = `;${map.mappings}`;
    outputs.push({ file: shown, path, code: typescript ? NO_CHECK + result.code : result.code, map: map.toString(), compiled: true, dependencies, dependents });
  }

  const errors = diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
  const ok = context.report(diagnostics);
  const outDir = options.outDir && resolve(context.cwd, options.outDir);
  if (ok && outDir) {
    for (const output of outputs) {
      const target = join(outDir, output.path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, output.code);
      if (output.map) writeFileSync(`${target}.map`, output.map);
    }
  }
  if (context.json) {
    context.emit({
      ok,
      diagnostics: diagnostics.map((diagnostic) => context.diagnostic(diagnostic)),
      operations: operations.map((operation) => ({ name: operation.name, kind: operation.kind, id: operation.id, file: context.display(operation.file) })),
      files: outputs.map((output) => ({
        file: output.file,
        compiled: output.compiled,
        dependencies: output.dependencies.map((dependency) => context.display(dependency)),
        dependents: output.dependents.map((dependent) => context.display(dependent)),
        ...(outDir && ok ? { output: context.display(join(outDir, output.path)), ...(output.map ? { map: context.display(join(outDir, `${output.path}.map`)) } : {}) } : {}),
        ...(options.stdout ? { code: output.code } : {}),
      })),
    });
  } else if (ok && options.stdout) {
    process.stdout.write(outputs[0]!.code);
  } else if (ok && outDir) {
    const compiled = outputs.filter((output) => output.compiled).length;
    console.log(`Wrote ${outputs.length} module(s) to ${context.display(outDir)}, ${compiled} compiled.`);
  }
  return errors.length ? 1 : 0;
}

/** The deepest directory both are in, however each writes its separators (on Windows the compiler's paths have `/`). */
export function commonDirectory(a: string, b: string, { dirname, isAbsolute, relative, resolve } = path): string {
  let at = resolve(a);
  for (;;) {
    const below = relative(at, b);
    if ((!/^\.\.([\\/]|$)/.test(below) && !isAbsolute(below)) || dirname(at) === at) return at;
    at = dirname(at);
  }
}
