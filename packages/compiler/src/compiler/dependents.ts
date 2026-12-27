/**
 * The modules a change reaches: by import, by name, by tsconfig, and the directories to watch.
 */
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import '../analysis/analysis-frames.ts';
import { type Ast } from '../checker/backend.ts';
import { isTestModule } from '../project/config.ts';
import { ServerGraph } from '../project/server.ts';
import { isBelow } from '../shared/file-paths.ts';
import { type TransformResult, type ModuleDependencies, type TransformOptions, resolveTsconfig } from './compiler-types.ts';
import { ProjectQueries } from './project-queries.ts';

export abstract class Dependents extends ProjectQueries {
  /** The overlay's key for the file `name` names, under whichever spelling it was overlaid (in `Edits`). */
  protected abstract overlayKeyOf(name: string): string | undefined;
  /** Compiles one module (in `Transforms`). */
  abstract transform(file: string, code?: string, options?: TransformOptions): TransformResult | undefined;
  protected abstract server(): ServerGraph;
  /** A module's source file to ask the server graph about (in `ServerNotes`). */
  protected abstract serverSourceFile(file: string): Ast.SourceFile | undefined;

  /**
   * Modules whose documents embed reads of this one, besides those that spread its
   * fragments: the modules of functions it calls that return data of their own query,
   * and so on. A new call site does not make it a dependency of anything yet, so
   * watchers have to ask.
   */
  dependentsOf(file: string): string[] {
    const seen = new Set<string>();
    const visit = (current: string) => {
      for (const next of this.analyze(current)?.feeds ?? []) {
        if (seen.has(next)) continue;
        seen.add(next);
        visit(next);
      }
    };
    visit(file);
    seen.delete(this.analysisOf(file)?.file ?? file);
    return [...seen].sort();
  }

  /**
   * What the compiled output of a module depends on, besides its own text. This is the
   * rule every build tool integration follows (watch files, cache keys, hot updates,
   * `tactiql transform --json`, `tactiql check --watch`), so it lives here alone.
   *
   * It is recorded, not listed: everything a module's analysis learns of other modules
   * comes through its `AnalysisHost` (`hostFor`), and everything the linking of its
   * operations takes from them through the linker's host. What was used is one of three:
   *
   * - another module's analysis (the fragments its documents spread, a function it calls,
   *   a value it reads): the output depends on what that module's output would depend on;
   * - the modules that can name something (the callers of a hook, the readers of a
   *   definition or a context, its providers, the writers of a list): a change of any file
   *   that reaches that module through imports can change the output (`importersOf`);
   * - what the whole project does: every member the project writes under a name a call
   *   reaches through an object it cannot see, so any change can change it (`anything`).
   *
   * What any query selects on a type a subscription's event holds, or (with
   * `mutationResults: 'shared'`) a mutation returns, is not recorded here: the linked operation
   * keeps the lists it read (`sharedReads`), and a build session compares them after each change
   * (`sharedReadsChanged`).
   *
   * What the type checker says about a module can depend on every file it reaches through
   * imports of values or types (a constant's literal type, a type alias, an overload) and on
   * every file that declares something without being imported (a script, `declare global`,
   * `declare module`). So the files are the import closures of the module and of every
   * module whose analysis it used, the global files, the schema, the generated module, the
   * config and the tsconfig with what it extends. With `serverComponents`, a module that
   * calls a hook also depends on the modules importing it: whether one of them is a server
   * module decides whether the call is an error (TACTIQL1185).
   *
   * With `serverComponents`, a module that calls a hook also depends on the modules that
   * reach it through imports: whether one of them is a server module with no `'use
   * client'` module on the way decides whether the call is an error (TACTIQL1185), and so
   * do the modules such a server module imports, which it can hand the module's functions
   * to (a component as a prop, a function to call). A module that starts importing it is
   * not among them yet (`importersOf`), nor one the server starts running through a value:
   * those whose part of what the server runs changed are found after a change (see
   * `serverChanges`).
   *
   * Files that appear or disappear can change what any import resolves to: a build session
   * compiles everything again then (see `BuildSession.affected`). Within these bounds, a
   * session compiles a module again and reports it only when its output did change.
   */
  dependencyOf(file: string): ModuleDependencies {
    return this.dependsOf(file, true);
  }

  /**
   * Whether a change of these files can change an output that depended on `depends` (see
   * `dependencyOf`), taken before the change: a file it lists changed, a module whose
   * importers it searched is `reached` from a changed one (see `reachedFrom`, before and
   * after the change), it was computed from the whole project, or a changed module writes a
   * member under a name it looked up now. What the server runs aside (see `serverChanges`).
   */
  changes(depends: ModuleDependencies, changed: ReadonlySet<string>, reached: ReadonlySet<string>): boolean {
    return depends.anything || depends.files.some((file) => changed.has(file)) || depends.importersOf.some((file) => reached.has(file)) ||
      (depends.names.length > 0 && [...changed].some((file) => this.isProjectSource(file) && this.writesMember(file, depends.names))) ||
      (depends.baseNames.length > 0 && depends.baseNames.some((name) => this.changedBaseNames(changed).has(name)));
  }

  /** The base names of the project's sources among `changed`, worked out once per set (`changes` asks it for every module). */
  private changedBaseNames(changed: ReadonlySet<string>): ReadonlySet<string> {
    let names = this.baseNamesOfChanged.get(changed);
    if (!names) this.baseNamesOfChanged.set(changed, names = new Set([...changed].filter((file) => this.isProjectSource(file)).map((file) => this.baseNameKey(file))));
    return names;
  }

  /** What a module's output (`linked`: the linking of its operations too) or else its analysis depends on (see `dependencyOf`). */
  private dependsOf(file: string, linked: boolean): ModuleDependencies {
    const self = this.analysisOf(file)?.file ?? file;
    const own = linked ? this.linkUses.get(self) : undefined;
    const reached = new Set<string>([self]);
    const queue = [self, ...(own?.analyses ?? [])];
    const importersOf = new Set<string>(own?.importers ?? []);
    let anything = own?.anything ?? false;
    const names = new Set<string>(own?.names ?? []);
    const baseNames = new Set<string>(own?.baseNames ?? []);
    while (queue.length) {
      const next = queue.pop()!;
      const module = this.analysisOf(next)?.file ?? next;
      if (module !== self && reached.has(module)) continue;
      reached.add(module);
      const uses = this.analysisUses.get(module);
      if (!uses) continue;
      if (uses.anything) anything = true;
      for (const name of uses.names) names.add(name);
      for (const name of uses.baseNames) baseNames.add(name);
      for (const importer of uses.importers) importersOf.add(this.analysisOf(importer)?.file ?? importer);
      for (const used of uses.analyses) if (!reached.has(this.analysisOf(used)?.file ?? used)) queue.push(used);
    }
    const files = new Set<string>();
    if (linked && this.dependsOnImporters(self)) {
      importersOf.add(self);
      // A server module importing it can hand what it imports on as a value (a component as a
      // prop, a function to call): the modules it imports decide whether the server runs it.
      for (const importer of this.importersOf([self])) {
        if (importer !== self && this.server().isServerModule(importer)) for (const imported of this.importClosure(importer)) files.add(imported);
      }
    }
    // (Only whole closures were added so far: what a file among them reaches is among them too.)
    for (const module of reached) if (!files.has(module)) for (const imported of this.importClosure(module)) files.add(imported);
    // A file created where an import of one of them that resolves nowhere looks makes it resolve (see `unresolvedImports`).
    for (const module of [...files, self]) for (const { candidates } of this.unresolvedImports(module)) for (const candidate of candidates) files.add(candidate);
    // A call that runs every implementation a type admits: any module of the project may add or drop one (a subclass of
    // another module, a class implementing an interface by its shape), whether or not this module reaches it. Those
    // writing a member of the name are among the modules reached; one that starts to is found by `names`.
    const dispatched = [...reached].some((module) => this.analysisOf(module)?.typeDispatched);
    for (const global of this.callerIndex().globalFiles()) files.add(global);
    for (const config of this.configFiles()) files.add(config);
    files.delete(self);
    files.delete(file);
    return { files: [...files].sort(), importersOf: [...importersOf].sort(), anything, names: [...names].sort(), baseNames: [...baseNames].sort(), dispatched };
  }

  /**
   * Whether a module writes a member under one of these names now (see `membersNamed`): one
   * that starts to changes what a lookup of the name finds. Its text names it first.
   */
  writesMember(file: string, names: readonly string[]): boolean {
    const analysis = this.analysisOf(file);
    if (!analysis) return false;
    return names.some((name) => this.filesSpelling(name).has(analysis.file) && analysis.membersNamed(name).length > 0);
  }

  /**
   * The modules whose text can write a member of the name: those spelling it, and for a
   * prototype set or a write of a name the compiler cannot tell (indexed under names no code
   * spells), those spelling the built-ins that make them.
   */
  protected filesSpelling(name: string): Set<string> {
    const words = name === '__proto__' ? ['__proto__', 'setPrototypeOf'] : name === '\0any' ? ['defineProperty', 'defineProperties', 'assign'] : [name];
    return new Set(words.flatMap((word) => [...this.callerIndex().filesWith(word)]));
  }

  /**
   * The files besides the sources that every module's output depends on: the schema, the
   * generated module, the tsconfig and the files it extends, and the config file.
   */
  configFiles(): string[] {
    return [...new Set<string>([...this.config.schema, this.config.output, ...this.tsconfigFiles(), ...this.config.configFiles, ...this.manifestFiles()])];
  }

  /**
   * Where the packages the project imports but that are not installed would appear (its
   * root's `node_modules`): when one does, what its imports resolve to changes.
   */
  missingPackages(): string[] {
    const names = this.callerIndex().unresolvedPackages().map((specifier) => specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/'));
    return [...new Set(names)].map((name) => join(this.config.root, 'node_modules', name)).filter((directory) => !existsSync(directory));
  }

  /**
   * The tsconfig and the files that make it what it is: those it `extends` (a path, or a
   * package in `node_modules`), and those of the projects it `references`, followed through
   * theirs. A change of any is a change of the project's options and files.
   */
  tsconfigFiles(): string[] {
    // Per snapshot: parsing a tsconfig is a request the checker spends milliseconds on, and
    // every module's dependencies name these files.
    if (this.tsconfigs) return [...this.tsconfigs];
    const out: string[] = [];
    const queue = [this.config.tsconfig];
    while (queue.length) {
      const file = queue.shift()!;
      if (out.includes(file)) continue;
      out.push(file);
      let raw: { extends?: unknown; references?: unknown } | undefined;
      try {
        raw = this.api.parseConfigFile(file).raw as typeof raw;
      } catch {
        continue;
      }
      const bases = typeof raw?.extends === 'string' ? [raw.extends] : Array.isArray(raw?.extends) ? raw.extends.filter((base): base is string => typeof base === 'string') : [];
      for (const base of bases) {
        const found = resolveTsconfig(file, base);
        if (found) queue.push(found);
      }
      for (const reference of Array.isArray(raw?.references) ? raw.references : []) {
        const path = (reference as { path?: unknown } | null)?.path;
        if (typeof path !== 'string') continue;
        const target = resolve(dirname(file), path);
        queue.push(/\.json$/.test(target) ? target : join(target, 'tsconfig.json'));
      }
    }
    this.tsconfigs = out;
    return [...out];
  }

  /** The files these files reach through imports, themselves included. */
  reachedFrom(files: readonly string[]): Set<string> {
    const out = new Set<string>();
    for (const file of files) for (const reached of this.importClosure(this.analysisOf(file)?.file ?? file)) out.add(reached);
    for (const file of files) out.add(file);
    return out;
  }

  /**
   * The relative imports of a project file that resolve to no file, with the paths a file created at would
   * make each resolve (see `CallerIndex.unresolvedImportsOf`): `dependencyOf` lists them, since what does
   * not exist yet is no import to follow, and a module created there changes what the file compiles to.
   */
  unresolvedImports(file: string): readonly { specifier: string; candidates: readonly string[] }[] {
    let known = this.unresolved.get(file);
    if (!known) this.unresolved.set(file, known = this.isProjectSource(file) ? this.callerIndex().unresolvedImportsOf(file) : []);
    return known;
  }

  /** The project files a file reaches through imports, itself included (every project file when imports could not be resolved). */
  private importClosure(file: string): ReadonlySet<string> {
    const known = this.closures.get(file);
    if (known) return known;
    const index = this.callerIndex();
    const reached = new Set<string>([file]);
    const queue = [file];
    while (queue.length) {
      const imports = index.importsOf(queue.pop()!);
      if (!imports) {
        const all = new Set<string>(index.projectFiles());
        all.add(file);
        this.closures.set(file, all);
        return all;
      }
      for (const target of imports) {
        if (reached.has(target)) continue;
        reached.add(target);
        queue.push(target);
      }
    }
    this.closures.set(file, reached);
    return reached;
  }

  /** Whether a module is a test, by the config's `tests` globs (see `isTestModule`). */
  isTest(file: string): boolean {
    let known = this.testModules.get(file);
    if (known === undefined) {
      this.recordingWork.testMatches++;
      this.testModules.set(file, (known = isTestModule(this.config, file)));
    }
    return known;
  }

  /** Whether a module is a test that only tests import, directly or not. */
  testOnly(file: string): boolean {
    let known = this.testFiles.get(file);
    if (known === undefined) {
      known = this.isTest(file) && this.importersOf([file]).every((importer) => this.isTest(importer));
      this.testFiles.set(file, known);
    }
    return known;
  }

  /** A test's importers can change which implementations a structural call includes in its selections. */
  testOnlyForDispatch(file: string): boolean {
    if (this.isTest(file)) this.projectWideLookup = true;
    return this.testOnly(file);
  }

  /**
   * The project files that reach one of these files through imports, these included; with every file where one of them
   * is seen without an import (a global file, a module that adds to another's types), unless `global` is false.
   */
  importersOf(files: readonly string[], global = true): string[] {
    const index = this.callerIndex();
    if (!this.reverseImports) {
      const reverse = new Map<string, Set<string>>();
      for (const file of index.projectFiles()) {
        const imports = index.importsOf(file);
        // Resolution failed: any file can import any other.
        if (!imports) return [...new Set([...files, ...index.projectFiles()])];
        for (const target of imports) {
          let importers = reverse.get(target);
          if (!importers) reverse.set(target, (importers = new Set()));
          importers.add(file);
        }
      }
      this.reverseImports = reverse;
    }
    const reached = new Set(files);
    const queue = [...files];
    while (queue.length) {
      for (const importer of this.reverseImports.get(queue.pop()!) ?? []) {
        if (reached.has(importer)) continue;
        reached.add(importer);
        queue.push(importer);
      }
    }
    // A global file is seen by every file without an import.
    if (global && files.some((file) => index.globalFiles().includes(file))) for (const file of index.projectFiles()) reached.add(file);
    return [...reached];
  }

  /**
   * The modules of the project whose output a change of these files can change (see
   * `dependencyOf`), these files aside. Every module is compiled to know: for tools that
   * ask once (`tactiql transform --json`); a build session keeps what it handed out instead.
   */
  affectedBy(files: readonly string[]): string[] {
    const changed = new Set(files.map((file) => this.analysisOf(file)?.file ?? file));
    const reached = this.reachedFrom(files);
    const out: string[] = [];
    for (const module of this.sourceFiles()) {
      const compiled = changed.has(module) ? undefined : this.transform(module);
      if (!compiled) continue;
      // (Operations that read the shared fields of a type: nothing is kept to compare with here, any change may change those lists.)
      if (compiled.operations.some((operation) => this.readsSharedFields(operation)) || this.changes(this.dependencyOf(module), changed, reached)) out.push(module);
    }
    for (const file of this.serverChanges()) if (!changed.has(file) && !out.includes(file)) out.push(file);
    return out.sort();
  }

  /**
   * With `serverComponents`: the modules whose part of what the server runs changed with the
   * last update (see `ServerGraph.signatures`) and whose output depends on it. What the server
   * runs can reach a module through values (a component handed on as a prop, a function
   * returned), which no import records.
   */
  serverChanges(): string[] {
    const before = this.serverSignatures;
    if (!this.config.serverComponents || !before) return [];
    const now = this.server().signatures();
    return [...new Set([...before.keys(), ...now.keys()])].filter((file) => before.get(file) !== now.get(file) && this.dependsOnImporters(file)).sort();
  }

  /** With `serverComponents`: whether a module's output depends on the modules importing it (see `dependencyOf`). */
  protected dependsOnImporters(file: string): boolean {
    if (!this.config.serverComponents || !this.isProjectSource(file) || /\.d\.[cm]?ts$/.test(file)) return false;
    const sourceFile = this.serverSourceFile(file);
    return !!sourceFile && this.server().dependsOnImporters(sourceFile);
  }

  /**
   * The source files the tsconfig names now, against those of the program: files created
   * or deleted since (or renamed: both), which nothing may have reported. A file the compiler
   * has as an overlay (an editor's buffer of a file not on disk) or from memory (a generated
   * file without writes) is not deleted.
   */
  membership(): { created: string[]; deleted: string[] } {
    const parsed = this.api.parseConfigFile(this.config.tsconfig);
    const now = new Set(parsed.fileNames.filter((file) => !file.includes('/node_modules/')));
    const before = new Set(this.program.getRootFileNames().filter((file) => !file.includes('/node_modules/')));
    return {
      created: [...now].filter((file) => !before.has(file)),
      deleted: [...before].filter((file) => !now.has(file) && !existsSync(file) && this.overlayKeyOf(file) === undefined && !this.generatedInMemory.has(file)),
    };
  }

  /**
   * Directories a new file of the project can appear in, for watchers that only see the
   * files they are given: those the tsconfig's `include` patterns search (a plain file
   * name in it is no directory to watch), or without them in this tsconfig (the default,
   * or inherited through `extends`), the topmost directories of the project's files.
   */
  watchDirectories(includeMissing = false): string[] {
    const tsconfig = this.config.tsconfig;
    const base = dirname(tsconfig);
    const candidates = new Set<string>();
    const raw = this.api.parseConfigFile(tsconfig).raw as { include?: unknown } | undefined;
    const include = Array.isArray(raw?.include) ? raw.include.filter((pattern): pattern is string => typeof pattern === 'string') : undefined;
    for (const pattern of include ?? []) {
      // The part before the first segment with a wildcard.
      const segments = pattern.split(/[\\/]/);
      const fixed: string[] = [];
      for (const segment of segments) {
        if (/[*?]/.test(segment)) break;
        fixed.push(segment);
      }
      const path = resolve(base, ...fixed);
      if (fixed.length < segments.length || !/\.[cm]?[jt]sx?$/.test(path)) candidates.add(path);
    }
    if (!include) for (const file of this.program.getRootFileNames()) if (!file.includes('/node_modules/')) candidates.add(dirname(file));
    const sorted = [...candidates].sort((a, b) => a.length - b.length);
    const out: string[] = [];
    for (const directory of sorted) {
      if (out.some((parent) => directory === parent || isBelow(parent, directory))) continue;
      if (includeMissing || existsSync(directory)) out.push(directory);
    }
    return out;
  }
}
