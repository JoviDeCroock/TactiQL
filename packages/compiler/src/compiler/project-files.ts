/**
 * The program's files and packages: names of modules, sources, packages that make forms, and closing the checker.
 */
import { existsSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import '../analysis/analysis-frames.ts';
import { isExternalPath } from '../analysis/builtins.ts';
import { ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import { clonesBehind, codeOf, packageAt, RENDERERS, rendersReact, type ClonedNames } from '../project/package-clones.ts';
import { moduleNameOf, moduleNamesFor, moduleParts } from '../project/module-names.ts';
import { type CheckerProcess } from '../checker/backend.ts';
import { CheckerEnded, type RequestWatch } from '../checker/checker-failure.ts';
import { SchemaModel } from '../schema/schema.ts';
import { type SpreadNode } from '../ir.ts';
import { currentFrame, readText, within, type ReadFrame } from '../checker/text-reads.ts';
import { type FormPackages, type UpdateOptions, generatedFiles, FORM_PACKAGE } from './compiler-types.ts';
import { CompilerStart } from './compiler-start.ts';

export abstract class ProjectFiles extends CompilerStart {
  /** Brings the compiler up to date with file changes (in `Edits`). */
  abstract update(options?: UpdateOptions): void;

  /** Re-reads the schema and regenerates the schema module. */
  reloadSchema(): void {
    this.schema = SchemaModel.fromFiles(this.config.schema, this.config.later, this.config.root);
    if (!this.writes) this.update({ overlay: this.generateInMemory() });
    else {
      this.writeSchemaModule();
      // The companions (graphql.cache.ts) change with the schema too.
      this.update({ changed: generatedFiles(this.config, this.schema).map((file) => file.path).filter((path) => existsSync(path)) });
    }
    // (To the program an edit of the generated modules; to every output, of what it is made from.)
    this.everythingAt = this.generation;
  }

  /**
   * The checker's process: its pid, and a promise that settles once it has ended (seen when the
   * event loop of the thread that made the compiler runs). Undefined when the backend does not
   * say. For a host that must end the checker itself when this thread cannot (a worker it stops).
   */
  checkerProcess(): CheckerProcess | undefined {
    return this.checkerChild;
  }

  close(): void {
    try {
      // Both backends dispose all snapshots here and close their channel in
      // a finally, even when a snapshot could not be created or disposed.
      this.api.close();
    } catch (error) {
      // A checker whose process ended has nothing left to close.
      if (!(error instanceof CheckerEnded)) throw error;
    } finally {
      void this.watchdog?.close();
      this.watchdog = undefined;
    }
  }

  /** The watchdog for the next request, told where the innermost analysis running last asked the checker. */
  protected watching(): RequestWatch | undefined {
    const watchdog = this.watchdog;
    if (!watchdog) return undefined;
    const analysis = this.running[this.running.length - 1];
    watchdog.at(analysis?.file, analysis?.askedAt() ?? -1);
    return watchdog;
  }

  protected isProjectSource(file: string): boolean {
    return /\.[cm]?[jt]sx?$/.test(file) && !isExternalPath(file) && file !== this.config.output;
  }

  /**
   * Every file of the project outside `node_modules`: its sources, declaration files and
   * the generated schema module (what a copy of the project needs to compile).
   */
  projectFiles(): string[] {
    return this.programFiles().filter((file) => !file.includes('/node_modules/'));
  }

  protected programFiles(): readonly string[] {
    return this.filesInSnapshot ??= this.program.getSourceFileNames();
  }

  /** The name a module's operations and fragments start with (see `moduleNamesFor`). */
  moduleNameFor(file: string): string {
    const key = this.baseNameKey(file);
    const naming = this.namingIndex();
    let names = this.moduleNames?.get(key);
    if (!names) {
      this.moduleNames ??= new Map();
      names = moduleNamesFor(naming.byKey.get(key) ?? [], this.config.root, this.isPackage);
      this.moduleNames.set(key, names);
    }
    // A path spelled otherwise than the program's (an importer's spelling, on a file system that ignores case) is that file.
    const spelled = names.has(file) ? file : naming.spelled.get(file.toLowerCase());
    if (spelled !== undefined) return names.get(spelled) ?? moduleNameOf(file);
    // A file that is not one of the modules naming each other (one of TactiQL's own packages, or not
    // in the program yet) is named among them, but never changes their names: those are cached.
    let name = this.strangerNames.get(file);
    if (name === undefined) {
      name = moduleNamesFor([...names.keys(), file], this.config.root, this.isPackage).get(file) ?? moduleNameOf(file);
      this.strangerNames.set(file, name);
    }
    return name;
  }

  /** The program's other modules of a file's base name: what may have given its module's name a directory. */
  namesakesOf(file: string): string[] {
    const lower = file.toLowerCase();
    return (this.namingIndex().byKey.get(this.baseNameKey(file)) ?? []).filter((other) => other.toLowerCase() !== lower);
  }

  /** The modules naming each other, by base name and by lower-case path (see `naming`). */
  private namingIndex(): { byKey: Map<string, string[]>; spelled: Map<string, string> } {
    if (this.naming) return this.naming;
    const byKey = new Map<string, string[]>();
    const spelled = new Map<string, string>();
    for (const file of this.namingFiles()) {
      const key = this.baseNameKey(file);
      const group = byKey.get(key);
      if (group) group.push(file);
      else byKey.set(key, [file]);
      const lower = file.toLowerCase();
      // Two files whose paths differ only by case: the first by path (`sourceFiles`), upper case first.
      if (!spelled.has(lower)) spelled.set(lower, file);
    }
    return this.naming = { byKey, spelled };
  }

  /**
   * The modules whose paths name each other (`moduleNameFor`): the program's sources, which leave out
   * TactiQL's own packages' files a project compiles from source (`isOwnPackagePath`): never the app's modules.
   */
  private namingFiles(): string[] {
    return this.sourceFiles();
  }

  /**
   * A file the project includes that one of TactiQL's own packages publishes (a config run from inside the runtime's
   * `src`, an app whose package.json is named `@tactiql/runtime`): it is that package's code, which a project never
   * compiles as its own (`isOwnPackagePath`). Said as an error of the config, not checked as an empty project.
   */
  protected refuseOwnPackages(): void {
    for (const file of this.program.getRootFileNames()) {
      if (!/\.[cm]?[jt]sx?$/.test(file) || /\.d\.[cm]?ts$/.test(file)) continue;
      const published = this.manifests.publisherOf(file);
      if (!published) continue;
      const { manifest, entry } = published;
      const why = entry === undefined
        ? `${manifest.file} names it "${manifest.name}" and has no "files": every file of it is published`
        : `${manifest.file} names it "${manifest.name}" and publishes "${entry}" ("files")`;
      throw new Error(
        `tactiql: ${file} is a file of ${manifest.name}, a package TactiQL publishes (${why}), so it is that package's code ` +
        `and is not compiled as the project's, yet ${this.config.tsconfig} includes it. Compile the app from a directory ` +
        `outside the package, or, if it is your app, give its package.json a name of its own.`,
      );
    }
  }

  /**
   * The package.json nearest each file of the program outside node_modules: what decides which of them TactiQL's own
   * packages publish (`isOwnPackagePath`). A change of one (a name, `files`) is a change of the project's options.
   */
  manifestFiles(): string[] {
    if (!this.manifestsInSnapshot) {
      const found = new Set<string>();
      for (const file of this.programFiles()) {
        if (file.includes('/node_modules/')) continue;
        const manifest = this.manifests.nearest(dirname(file));
        if (manifest) found.add(manifest.file);
      }
      this.manifestsInSnapshot = [...found].sort();
    }
    return [...this.manifestsInSnapshot];
  }

  /** A module's analysis (in `Analyses`). */
  protected abstract analysisOf(file: string): ModuleAnalysis | undefined;

  /**
   * What the packages an element reaches (`ModuleAnalysis.elementReach`) may set on it, from their `cloneElement()` calls:
   * for one that may go anywhere, every declaration file of the program whose package depends on React or Preact. `written`:
   * whether the names matter when any prop may be set (the element has the prop). An install changes the program, which
   * makes a new snapshot.
   */
  clonedByPackages(spread: SpreadNode, written: boolean): ClonedNames {
    const { files, unseen } = this.analysisOf(spread.file)!.elementReach(spread.passed.leaves!);
    const key = `${written ? '=' : ''}${unseen ? '*' : files.join('\n')}`;
    let set = this.packageClones.get(key);
    if (!set) this.packageClones.set(key, set = clonesBehind(unseen ? this.elementPackageFiles() : files, this.config.root, !written));
    return set;
  }

  /** The program's files of the packages that depend on React or Preact. */
  private elementPackageFiles(): string[] {
    const renders = new Map<string, boolean>();
    return this.programFiles().filter((file) => {
      const at = packageAt(file);
      if (!at || RENDERERS.has(at.name)) return false;
      let depends = renders.get(at.directory);
      if (depends === undefined) renders.set(at.directory, depends = rendersReact(codeOf(at, this.config.root)));
      return depends;
    });
  }

  /**
   * The packages a module may import a react-hook-form form from (`formImports`), from the program's file names and
   * package.json files, with no checker request: none when no file of react-hook-form is in the program, installed or
   * declared by a declaration file of the project (`declare module 'react-hook-form'`); otherwise react-hook-form and each
   * package of the program whose package.json depends on one of them (a kit that hands on its `useForm`): installed, or
   * outside node_modules (a monorepo's own package, reached by a workspace link, a relative path or `paths`), by the
   * package.json nearest its files (`manifestFiles`). An install that brings react-hook-form in changes the program's
   * files, which makes a new snapshot, and so does a change of a package.json nearest a file of the program.
   */
  formPackages(): FormPackages {
    return this.formMakers.get('', () => {
      const dirs = new Map<string, string>();
      for (const file of this.programFiles()) {
        const found = /^(.*\/node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(file.replace(/\\/g, '/'));
        if (!found) continue;
        const name = found[2]!.startsWith('@types/') ? found[2]!.slice(7).replace(/^(.+)__/, '@$1/') : found[2]!;
        if (!dirs.has(name)) dirs.set(name, found[1]!);
      }
      const installed = new Set(dirs.keys());
      // A stand-in for the package written in the project (a test's declarations): its text is read, as a frame records.
      const declared = () => this.projectFiles().some((file) => {
        if (!/\.d\.[cm]?ts$/.test(file) || file === this.config.output) return false;
        readText(file);
        const text = this.overlay.get(file) ?? (existsSync(file) ? readFileSync(file, 'utf8') : '');
        return new RegExp(`declare\\s+module\\s+['"]${FORM_PACKAGE}['"]`).test(text);
      });
      if (!dirs.has(FORM_PACKAGE) && !declared()) return { names: new Set<string>(), installed, local: [] };
      // The packages of the program outside node_modules, by the package.json nearest their files.
      const localDirs = new Map<string, string>();
      for (const file of this.manifestFiles()) {
        const manifest = this.manifests.nearest(dirname(file));
        if (manifest?.name && !dirs.has(manifest.name)) {
          dirs.set(manifest.name, manifest.dir);
          localDirs.set(manifest.name, manifest.dir);
        }
      }
      const makers = new Set([FORM_PACKAGE]);
      const dependencies = new Map<string, readonly string[]>();
      const dependsOn = (name: string): readonly string[] => {
        let found = dependencies.get(name);
        if (!found) {
          found = [];
          try {
            const manifest = JSON.parse(readFileSync(join(dirs.get(name)!, 'package.json'), 'utf8')) as Record<string, unknown>;
            for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
              const listed = manifest[field];
              if (listed && typeof listed === 'object') found = [...found, ...Object.keys(listed)];
            }
          } catch {
            // No package.json to read (a directory of loose declarations): it depends on nothing we can see.
          }
          dependencies.set(name, found);
        }
        return found;
      };
      for (let grew = true; grew;) {
        grew = false;
        for (const name of dirs.keys()) {
          if (makers.has(name) || !dependsOn(name).some((each) => makers.has(each))) continue;
          makers.add(name);
          grew = true;
        }
      }
      return { names: makers, installed, local: [...localDirs].filter(([name]) => makers.has(name)).map(([, dir]) => dir) };
    });
  }

  /**
   * Whether a module that imports these specifiers may make a react-hook-form form (`formsPossible`), by
   * path arithmetic and package.json files, with no checker request. A package's name opens it when the package is one of
   * `formPackages`. A relative (or absolute) specifier opens it when the package.json nearest the path it names is one of
   * those and not the module's own: a monorepo app importing its form package by path. A specifier that names no package
   * of the program (an alias of `paths`, a package not installed) opens it when a package of the set lies outside
   * node_modules other than the module's own: where an alias leads is the tsconfig's to say, and reading it is a
   * request, so the module is asked as if it led there. A Node builtin opens nothing.
   */
  formImports(file: string, specifiers: readonly string[]): boolean {
    const makers = this.formPackages();
    if (!makers.names.size) return false;
    const own = this.manifests.nearest(dirname(file))?.dir;
    return specifiers.some((specifier) => {
      if (/^\.\.?(\/|$)|^\//.test(specifier)) {
        const manifest = this.manifests.nearest(resolve(dirname(file), specifier));
        return !!manifest && manifest.dir !== own && makers.names.has(manifest.name);
      }
      const steps = specifier.split('/');
      const name = steps[0]!.startsWith('@') ? steps.slice(0, 2).join('/') : steps[0]!;
      if (makers.names.has(name)) return true;
      if (makers.installed.has(name) || isBuiltin(specifier)) return false;
      return makers.local.some((dir) => dir !== own);
    });
  }

  /** What groups modules that may need their directories in their names: the base name, in any case (see `moduleParts`). */
  baseNameKey(file: string): string {
    let key = this.baseNameKeys.get(file);
    if (key === undefined) this.baseNameKeys.set(file, key = moduleParts(file, this.config.root, this.isPackage).base.toLowerCase());
    return key;
  }

  /** The text of a file as the checker has it now (an overlay included), or undefined when it is no file of the program. */
  sourceTextOf(file: string): string | undefined {
    return this.program.getSourceFile(file)?.text;
  }

  /**
   * What `build` makes of this snapshot (`fieldReads`' index of every read in the project), made once and kept until the
   * program changes. Plain data only, no nodes: it is built from analyses and links, each of which records what it read
   * in its own frame, and asked from outside any (an editor, the CLI).
   */
  /** @internal The frame of a question asked from outside any frame, undefined under one (see `questions`). */
  questionFrame(): ReadFrame | undefined {
    return currentFrame() ? undefined : this.questions;
  }

  perSnapshot<T>(name: string, build: () => T): T {
    if (this.snapshotData.has(name)) return this.snapshotData.get(name) as T;
    const value = currentFrame() ? build() : within(this.questions, build);
    this.snapshotData.set(name, value);
    return value;
  }

  /**
   * Source files of the project that may contain selections: not a package's (`isExternalPath`), which a
   * file TactiQL's own packages publish is, reached as source (`paths` to the runtime's `src`).
   */
  sourceFiles(): string[] {
    // By path, not in the program's order, which an edit can change: what comes out of a check (the
    // order of its operations and diagnostics, which of two of one name is reported) is a cold check's.
    return [...(this.sourcesInSnapshot ??= this.programFiles()
      .filter((file) => !isExternalPath(file) && file !== this.config.output).sort())];
  }
}
