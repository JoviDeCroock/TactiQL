/**
 * `Compiler`: checks a project, transforms its modules and answers questions about them. The top
 * of the chain of this folder's classes, one subject each, over the state in `compiler-state.ts`.
 */
import { basename, relative, sep } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import '../analysis/analysis-frames.ts';
import { ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import { type AnalysisHost } from '../analysis/analysis-types.ts';
import { loadBackend, type Sync } from '../checker/backend.ts';
import { during } from '../shared/doing.ts';
import type { Steps } from '../shared/steps.ts';
import { type ResolvedConfig } from '../project/config.ts';
import { guardNotes, keyedNotes } from '../reports/guard-notes.ts';
import { codes, enrich, type Diagnostic } from '../diagnostics/diagnostics.ts';
import { orphanReads } from '../link/orphan-reads.ts';
import { walkSelectionSets, type FragmentIR, type OperationIR, type SelectionSet, type SpreadNode } from '../ir.ts';
import { SchemaModel } from '../schema/schema.ts';
import { entered, ownFrame, within } from '../checker/text-reads.ts';
import { type HandedMembers, type LinkedOperation, type UnsentOperation, LEFT_OUT, WHOLE_CHECK, manifestOf, type CheckOptions, CheckCancelled, type CheckResult, type CompilerOptions, selectedPaths, unique, copyCheck } from './compiler-types.ts';
import { Transforms } from './transforms.ts';

export class Compiler extends Transforms implements AnalysisHost {
  /** `schema`: already built from this config's schema files (`tactiql codegen` builds it once). */
  static async create(config: ResolvedConfig, schema?: SchemaModel, options: CompilerOptions = {}): Promise<Compiler> {
    const backend = await loadBackend(config.backend, config.root);
    // A cached import only waits for a microtask. In a loop of builds Node would
    // keep every exited checker and worker until the last synchronous build ends.
    await nextTurn();
    return new Compiler(config, backend, schema ?? SchemaModel.fromFiles(config.schema, config.later, config.root), options);
  }

  /**
   * A compiler for another config of the same project, with this one's backend (a config
   * that changed while a dev server runs). Throws when the backend is another one, or the
   * config does not fit the schema: this compiler is left as it was.
   */
  restart(config: ResolvedConfig): Compiler {
    if (config.backend !== undefined && config.backend !== this.backend.name) {
      throw new Error(`tactiql: the config's backend changed to "${config.backend}": restart to use it.`);
    }
    try {
      return new Compiler(config, this.backend, SchemaModel.fromFiles(config.schema, config.later, config.root), { writes: this.writes });
    } catch (error) {
      // It may have written its schema module: this compiler's is the one in use.
      this.writeSchemaModule();
      throw error;
    }
  }

  /**
   * What `check` reports of one module before it links any operation: what its own analysis
   * finds, and its parse error. An editor's first answer while typing; `check([file])` also has
   * the problems of its operations and of those its reads are part of. Undefined when the file is
   * not a module of the project.
   */
  moduleDiagnostics(file: string): Diagnostic[] | undefined {
    const analysis = this.analyze(file);
    if (!analysis) return undefined;
    // In the frame `ownDiagnostics` reads in (the module's output frame): what these read of other files is the module's.
    return this.shown(unique(within(this.outputFrame(analysis.file), () => {
      // `analysis.diagnostics` is what the analysis computed: owed as its frame owes it.
      entered(analysis.file);
      return [...this.parseDiagnostics(analysis), ...analysis.diagnostics];
    })));
  }

  check(files?: readonly string[], options: CheckOptions = {}): CheckResult {
    // The same question of the same snapshot is a lookup: what it answered, by the files it was given (none: the whole
    // project), in arrays of its own for a caller that changes them. A check that throws keeps nothing: one that is
    // cancelled throws before it answers. `cancelled` does not change an answer, so it is not part of the key.
    return copyCheck(this.checksInSnapshot.get(files ? JSON.stringify(files) : '', () => this.cancellable(options.cancelled, () => this.checkFiles(files))));
  }

  /**
   * `check(files)` in steps: a step analyses one module of what it checks, finds its own diagnostics, or links one of
   * their operations, in the order the check does (the modules the operations are made of after the module, when `files` is given); the check
   * then finds them done. Before an operation is linked, the modules of the fragments it spreads are analysed, one a
   * step, and so are those the index of reads by type would analyse for a subscription's event or a shared mutation
   * result (`sharedFields`): its link analyses no module but those, in the end, it finds some other way.
   */
  *checkSteps(files?: readonly string[]): Steps<CheckResult> {
    const queue = files ? [...files] : [...this.schemaModules()];
    const visited = new Set<string>();
    const spread = new Set<string>();
    for (let index = 0; index < queue.length; index++) {
      yield;
      const analysis = this.analyze(queue[index]!);
      if (!analysis || visited.has(analysis.file)) continue;
      visited.add(analysis.file);
      // Its own diagnostics: a check of some modules asks for each one's parse errors (the whole project's are one request).
      if (files) {
        yield;
        this.ownDiagnostics(analysis, undefined, this.config.persisted?.stripDocuments ?? false);
      }
      for (const operation of analysis.operations) {
        yield* this.spreadModulesSteps(operation, spread);
        const shared = operation.operation === 'subscription' ? this.config.subscriptionResults === 'shared' : operation.operation === 'mutation' && this.config.mutationResults === 'shared';
        // A mutation's result that carries what every query reads links every query first: one a step.
        if (shared) yield* operation.operation === 'mutation' ? this.projectQueriesSteps() : this.sharedFieldsSteps();
        yield;
        const linked = during({ task: 'linking', operation: operation.name, file: operation.file }, () => this.link(operation));
        if (files) queue.push(...linked.dependencies);
      }
    }
    yield;
    return this.check(files);
  }

  /** The modules of the fragments a root spreads, and of those they spread, analysed one a step (`seen`: those done). */
  private *spreadModulesSteps(root: OperationIR | FragmentIR, seen: Set<string>): Steps<void> {
    const spreads: SpreadNode[] = [];
    walkSelectionSets(root.set, (set) => spreads.push(...set.spreads.values()));
    for (const each of spreads) {
      const key = `${each.file}\0${each.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      yield;
      const fragment = this.analyze(each.file)?.fragments.get(each.name);
      if (fragment) yield* this.spreadModulesSteps(fragment, seen);
    }
  }

  /** Whether the index of reads by type has modules to analyse before its next answer (see `sharedFieldsSteps`). */
  get sharedFieldsStale(): boolean {
    return this.queryFields.stale;
  }

  /** The modules the index of reads by type analyses when it is next asked (`sharedFields`), analysed one a step. */
  *sharedFieldsSteps(): Steps<void> {
    for (const file of this.queryFields.pending(() => this.schemaModules())) {
      yield;
      this.analyze(file);
    }
  }

  /** Runs `run` with `cancelled` asked (see `CheckOptions`), as well as what an enclosing call asks. */
  private cancellable<T>(cancelled: (() => boolean) | undefined, run: () => T): T {
    if (!cancelled) return run();
    const outer = this.cancelled;
    this.cancelled = outer ? () => outer() || cancelled() : cancelled;
    try {
      return run();
    } finally {
      this.cancelled = outer;
    }
  }

  /**
   * Stops a check that is cancelled (`CheckOptions`). Inside an analysis or a link what is under way is
   * half done: everything derived from the checker is dropped first, as after an analysis that failed.
   */
  protected checkpoint(): void {
    if (!this.cancelled?.()) return;
    if (this.analyzing > 0 || this.linkDepth > 0) this.bind();
    throw new CheckCancelled();
  }

  /**
   * The modules a type of the schema can be in (see `CallerIndex.schemaRegion`), in the order of `sourceFiles`; every
   * module where imports do not tell. The rest is never analysed whole for a check of the project, only asked for what
   * its functions do where one of these calls them. One of them can still get data: handed to its function or kept in
   * its store by a type of its own, which then says what is read, or by one that says less (`any`, `unknown`), or by a
   * way no import shows (it adds itself to a list the region runs). The read or the refusal is then the region's, at the
   * place the data leaves it, so the module itself has nothing to say, but of an object it hands on in turn where the
   * compiler cannot follow it (`handsLooseObject`), which is checked whole all the same, and of the data a function it
   * was given returns: where one of these hands such a function on (`handsOnGetter`), every module is checked whole.
   */
  schemaModules(): readonly string[] {
    return this.perSnapshot('schemaModules', () => {
      const region = this.callerIndex().schemaRegion(this.config.output, this.backend.ast.SyntaxKind);
      return region ? this.sourceFiles().filter((file) => region.has(file)) : this.sourceFiles();
    });
  }

  /** @internal The modules no type of the schema can be in that the analyses made so far found data in all the same. */
  dataLandedIn(): string[] {
    return within(ownFrame(), () => {
      const reached = this.reachedBySchema();
      return [...this.analyses.values()].flatMap((analysis) => (analysis && !reached.has(analysis.file) && analysis.holdsData() ? analysis.file : []));
    });
  }

  /**
   * The modules that hand data on: those a type of the schema can be in and, once a check of the project is made, those
   * its analyses found data in (a function the project hands to a list by a way no import shows reads what the list is
   * run with). Not all they looked into: most of what a module calls is handed none. Before a check, every module.
   */
  handingModules(): readonly string[] {
    if (!this.checkedWhole()) return this.sourceFiles();
    return this.perSnapshot('handingModules', () => {
      const region = new Set(this.schemaModules());
      const sources = this.sourceFiles();
      if (region.size === sources.length) return sources;
      const reached = new Set(region);
      for (const file of reached) {
        for (const uses of [this.analysisUses, this.linkUses, this.outputUses]) for (const other of uses.get(file)?.analyses ?? []) reached.add(other);
      }
      return sources.filter((file) => region.has(file) || (reached.has(file) && this.analyses.get(file)?.holdsData()));
    });
  }

  /**
   * A module's analysis, for its reads: whole, unless a check of the project left the module out. Nothing of the schema
   * landed in it then, so all it can have is reads of members the data was handed to, which are asked for by name
   * (`handedMembers`) and take no analysis of the rest.
   */
  forReads(file: string, handed: HandedMembers | undefined = this.handedMembers()): ModuleAnalysis | undefined {
    return handed?.left.has(file) ? this.analysisOf(file) : this.analyze(file);
  }

  /** A module's analysis as it is, run or not: for what its text and types tell. */
  unanalysed(file: string): ModuleAnalysis | undefined {
    return this.analysisOf(file);
  }

  /** After a check of the project: the names of the members the data was handed to, and the modules it left out. */
  handedMembers(): HandedMembers | undefined {
    if (!this.checkedWhole()) return undefined;
    return this.perSnapshot('handedMembers', () => {
      const handing = new Set(this.handingModules());
      return { modules: [...handing], names: this.membersHandedBy(handing), left: new Set(this.sourceFiles().filter((file) => !handing.has(file))) };
    });
  }

  /**
   * What these modules (analysed here) hand their data to: as `handedMembers` says it of the project after a check, for the
   * reads of the operations made of them (`fieldModules`). A read lands in an operation or a fragment of its own module, so
   * in any other module only a read of such a member lands in theirs. `readers`: the modules to look in, and of those
   * `left` are the ones a check leaves out.
   */
  handedBy(modules: readonly string[]): HandedMembers & { readonly readers: readonly string[] } {
    let getters = false;
    for (const file of modules) if (this.analyze(file)?.handsOnGetter(true)) getters = true;
    const reached = new Set([...this.schemaModules(), ...modules]);
    const readers = this.readersOf(modules);
    const left = getters ? [] : readers.filter((file) => !reached.has(file) && !this.analysisOf(file)?.handsLooseObject());
    return { modules, names: this.membersHandedBy(modules), left: new Set(left), readers };
  }

  private membersHandedBy(modules: Iterable<string>): Set<string> {
    return new Set([...modules].flatMap((file) => this.analyses.get(file)?.structural.map(({ field }) => field) ?? []));
  }

  /**
   * The modules a read of the project's operations can be in: those that hand data on (see `handingModules`), and those
   * that can read a member of a type of the project's own the data was handed to. Before a check, every module.
   */
  readingModules(): readonly string[] {
    if (!this.checkedWhole()) return this.sourceFiles();
    return this.perSnapshot('readingModules', () => this.readersOf(this.handingModules()));
  }

  /**
   * These modules, and those that can read a member of a type of the project's own they hand data to (as they are analysed
   * by now): they name the member, and import the module declaring it.
   */
  readersOf(handing: readonly string[]): readonly string[] {
    const sources = this.sourceFiles();
    if (handing.length === sources.length) return sources;
    const reached = new Set(handing);
    const paths = this.modulesByPath().exact;
    // By member name: the modules declaring it, or any module, for a member declared outside the project's.
    const members = new Map<string, Set<string> | 'any'>();
    for (const file of handing) {
      for (const { field, declarations } of this.analyses.get(file)?.structural ?? []) {
        for (const declaration of declarations) {
          const known = members.get(field);
          const declares = paths.get(declaration.slice(0, declaration.lastIndexOf(':')));
          if (known === 'any') continue;
          if (!declares) members.set(field, 'any');
          else if (known) known.add(declares);
          else members.set(field, new Set([declares]));
        }
      }
    }
    const importers = new Map<string, ReadonlySet<string>>();
    for (const [field, declaring] of members) {
      const files = declaring === 'any' ? undefined : [...declaring].sort();
      const key = files?.join('\n') ?? '';
      let known = importers.get(key);
      if (files && !known) importers.set(key, (known = new Set(this.importersOf(files))));
      for (const file of this.callerIndex().filesContaining(field)) if (!known || known.has(file)) reached.add(file);
    }
    return sources.filter((file) => reached.has(file));
  }

  /** The project's modules by the path a declaration has: as the program knows it, and in lower case. Once per snapshot, as its modules are. */
  modulesByPath(): { readonly exact: ReadonlyMap<string, string>; readonly folded: ReadonlyMap<string, string> } {
    return this.perSnapshot('modulesByPath', () => {
      const built = { exact: new Map<string, string>(), folded: new Map<string, string>() };
      for (const file of this.sourceFiles()) {
        built.exact.set(file, file);
        built.folded.set(file.toLowerCase(), file);
        // A module's path is a function of its file name, so no text a kept result depends on (each snapshot binds
        // the program anew): not owed by whoever asks.
        const path = within(ownFrame(), () => this.sourceFileOf(file)?.path);
        if (path) built.exact.set(path, file);
      }
      return built;
    });
  }

  private checkFiles(files: readonly string[] | undefined): CheckResult {
    if (files) return this.checkModules(files);
    const result = this.checkModules(this.sourceFiles(), new Set(this.schemaModules()));
    // Kept for the snapshot: which operations include a fragment is then a filter of these (`operationsIncluding`).
    this.snapshotData.set(WHOLE_CHECK, result);
    return result;
  }

  /** Checks the modules given, and what their operations depend on; with `whole`, the project's, analysing those of `whole`. */
  private checkModules(files: readonly string[], whole?: ReadonlySet<string>): CheckResult {
    // What each module says, by its place in `files`: those looked at again after the others (see `landed`) say it in theirs.
    const own = new Map<string, Diagnostic[]>();
    const say = (file: string, said: readonly Diagnostic[]) => own.get(file)?.push(...said) ?? own.set(file, [...said]);
    const operations: LinkedOperation[] = [];
    const stubs: LinkedOperation[] = [];
    const elsewhere = (root: OperationIR | FragmentIR) =>
      ({ related: [this.locate(root.file, root.start, root.end, `the other "${root.name}"`)] });

    const queue = [...files];
    // The whole project's parse errors in one request, by file (a module's own, when only some are checked).
    let parsed: Map<string, Sync.Diagnostic[]> | undefined;
    if (whole) {
      parsed = new Map();
      for (const each of this.program.getSyntacticDiagnostics(queue)) {
        const list = parsed.get(each.fileName ?? '');
        if (list) list.push(each);
        else parsed.set(each.fileName ?? '', [each]);
      }
    }
    const visited = new Set<string>();
    const outside = new Set<ModuleAnalysis>();
    // Of those left out, the ones the others put data in all the same (by a type parameter, by what a callback returns)
    // are analysed whole after them.
    const landed = new Set<string>();
    // Once one hands on a function that returns data, all of them are: which of them keeps it, and what it does with it, is
    // for its analysis to say.
    const asked = new Set<string>();
    let getters = false;
    let clean = true;
    const more = (): boolean => {
      const before = queue.length;
      // (What is no such function in a project without an error may be one once there is.)
      if (clean && [...own.values()].some((said) => said.some(({ severity }) => severity === 'error'))) {
        clean = false;
        asked.clear();
      }
      for (const file of getters ? [] : visited) {
        if (asked.size === asked.add(file).size || !this.analyses.get(file)?.handsOnGetter(clean)) continue;
        getters = true;
        break;
      }
      for (const module of outside) {
        if (!getters && !module.holdsData()) continue;
        outside.delete(module);
        own.delete(module.file);
        landed.add(module.file);
        queue.push(module.file);
      }
      return queue.length > before;
    };
    for (let index = 0; index < queue.length || (whole && more()); index++) {
      this.checkpoint();
      if (whole && !whole.has(queue[index]!) && !landed.has(queue[index]!)) {
        const module = this.analysisOf(queue[index]!);
        if (!module) continue;
        // (One that hands an object on where the compiler cannot follow it has that to say, see `handsLooseObject`.)
        if (!module.handsLooseObject()) {
          outside.add(module);
          say(module.file, this.textDiagnostics(module, parsed!, this.config.persisted?.stripDocuments ?? false));
          continue;
        }
      }
      const analysis = this.analyze(queue[index]!);
      if (!analysis || visited.has(analysis.file)) continue;
      visited.add(analysis.file);
      say(analysis.file, this.ownDiagnostics(analysis, parsed, this.config.persisted?.stripDocuments ?? false));
      for (const operation of analysis.operations) {
        this.checkpoint();
        const linked = during({ task: 'linking', operation: operation.name, file: operation.file }, () => this.link(operation));
        say(analysis.file, linked.diagnostics);
        // A feed read again by each parent's path is never sent: its routes' pages operations are (`unsent`).
        if (linked.derived) stubs.push(linked);
        else operations.push(linked);
        // A route's pages operation, by its own name (\`tactiql print\`), once however many parents share it.
        for (const route of linked.routes ?? []) if (!operations.includes(route.pages)) operations.push(route.pages);
        if (!whole) queue.push(...linked.dependencies);
      }
    }

    const place = new Map(landed.size ? files.map((file, index) => [file, index]) : []);
    const inOrder = landed.size ? [...own.keys()].sort((a, b) => (place.get(a) ?? files.length) - (place.get(b) ?? files.length)) : [...own.keys()];
    const diagnostics = inOrder.flatMap((file) => own.get(file)!);
    // Every fragment and operation by name, to report two of one name (see `duplicateNames`).
    const named = new Map<string, { root: OperationIR | FragmentIR; analysis: ModuleAnalysis }[]>();
    const name = (key: string, root: OperationIR | FragmentIR, analysis: ModuleAnalysis) => {
      const group = named.get(key);
      if (group) group.push({ root, analysis });
      else named.set(key, [{ root, analysis }]);
    };
    for (const file of inOrder) {
      const analysis = visited.has(file) ? this.analyses.get(file) : undefined;
      // `Foo.test.tsx` and `Foo.tsx` make the same names: the test's reads are never in the app's
      // documents (see `appLinker`), and a test's own query that uses both is reported where it is linked.
      for (const fragment of analysis?.fragments.values() ?? []) name(`fragment:${this.testOnly(fragment.file) ? 'test' : 'app'}:${fragment.name}`, fragment, analysis!);
      for (const operation of analysis?.operations ?? []) name(`operation:${operation.name}`, operation, analysis!);
    }
    diagnostics.push(...this.duplicateNames(named, elsewhere));
    diagnostics.push(...this.duplicateDefinitions(operations));
    // Reads that land in no operation of the project, of a function handed on as a value (see orphan-reads.ts). In a
    // frame of its own: what it reads of the modules' text is the whole check's, which is not kept past their texts.
    if (whole) {
      const checked = inOrder.filter((file) => visited.has(file)).flatMap((file) => this.analyses.get(file) ?? []);
      diagnostics.push(...within(ownFrame(), () => orphanReads(this, checked, [...operations, ...stubs], diagnostics, undefined, [...outside])));
    }
    if (whole) this.snapshotData.set(LEFT_OUT, new Set([...outside].map((module) => module.file)));
    const graphcache = this.graphcacheDiagnostic();
    if (graphcache) diagnostics.push(enrich(graphcache));

    const fed = !whole ? this.operationsFedBy(files).filter((operation) => !operations.includes(operation)) : [];
    for (const operation of fed) diagnostics.push(...operation.diagnostics);

    const unsent = stubs.map((stub): UnsentOperation => ({
      name: stub.name, kind: 'query', file: stub.file, variables: stub.variables, feed: stub.feed!,
      sentBy: [...new Set(operations.flatMap((operation) => (operation.routes ?? []).filter((route) => route.feed === stub.name).map((route) => route.pages.name)))].sort(),
    }));
    return { diagnostics: this.shown(unique(diagnostics)), operations, fed, manifest: manifestOf(operations), unsent };
  }

  /**
   * @internal Whether a change of `changed` may leave reads in no operation (TACTIQL1020, which only a whole check
   * says): of a function in one of these modules, in a module they import, or in one of `left`, whose fragments an
   * operation included before the change and none does now. `operations` are the project's, as they are now. It looks
   * at the modules around these alone, so what it finds is for a whole check to confirm.
   */
  mayLoseReads(changed: ReadonlySet<string>, left: Iterable<string>, operations: readonly LinkedOperation[]): boolean {
    return within(ownFrame(), () => {
      const sources = new Set(this.sourceFiles());
      const files = new Set([...changed, ...left].filter((file) => sources.has(file)));
      const index = this.callerIndex();
      for (const file of changed) for (const { target } of index.resolvedImportsOf(file)) if (target && sources.has(target)) files.add(target);
      const included = new Set(operations.flatMap((operation) => operation.fragments.map((fragment) => `${fragment.file}\0${fragment.name}`)));
      const alone = [...files].filter((file) => [...this.analyze(file)?.fragments.values() ?? []].some((fragment) => !included.has(`${fragment.file}\0${fragment.name}`)));
      // What may spread those: the modules importing theirs.
      for (const file of alone.length ? this.importersOf(alone, false) : []) if (sources.has(file)) files.add(file);
      return orphanReads(this, [...files].flatMap((file) => this.analyze(file) ?? []), operations, [], changed).length > 0;
    });
  }

  /** @internal The whole check made of this snapshot, if one was: every operation of the project, linked. */
  checkedWhole(): CheckResult | undefined {
    return this.snapshotData.get(WHOLE_CHECK) as CheckResult | undefined;
  }

  /**
   * The notes of operations (TACTIQL1342: what a guard the query cannot keep covers is fetched
   * whatever it says), as the project shows them. Not in `transform` or `check`'s diagnostics:
   * the code is right as it is, and they cost a walk of every spread, so they are made only for
   * who asks (`tactiql check`, a dev server's save).
   */
  notes(operations: readonly LinkedOperation[]): Diagnostic[] {
    const out: Diagnostic[] = [];
    for (const operation of operations) {
      const ir = this.noted.get(operation);
      if (!ir) continue;
      let notes = this.notesOf.get(operation);
      if (!notes) this.checkpoint();
      if (!notes) this.notesOf.set(operation, notes = [...guardNotes(this, ir, operation), ...keyedNotes(this, ir, operation)]);
      out.push(...notes);
    }
    return this.shown(unique(out));
  }

  /**
   * The notes of what `check(files)` checked: those of its operations, and those of the operations elsewhere
   * that these modules' reads are part of (`fed`) where they land in these modules. A definition's
   * (`defineQuery`) list rendered here as rows that each read their object again is TACTIQL1349 here,
   * where the definition's own module may not be checked.
   */
  checkedNotes(checked: CheckResult, files?: readonly string[], options: CheckOptions = {}): Diagnostic[] {
    return this.cancellable(options.cancelled, () => this.notesOfChecked(checked, files));
  }

  private notesOfChecked(checked: CheckResult, files: readonly string[] | undefined): Diagnostic[] {
    const own = this.notes(checked.operations);
    if (!files) return own;
    const named = new Set(files.map((file) => this.analyze(file)?.file ?? file));
    const fed = this.notes(checked.fed).filter((note) => named.has(note.file) &&
      !own.some((other) => other.code === note.code && other.file === note.file && other.start === note.start));
    return [...own, ...fed];
  }

  /**
   * The diagnostics the project shows: without the notes and warnings its config turns off
   * (`diagnostics: { TACTIQL1342: 'off' }`), and those under a `tactiql-ignore <code>` comment on
   * the line before (or at the end of their line); those it makes errors (`{ TACTIQL1372: 'error' }`)
   * as errors. Errors are always shown. The one place a severity is decided: the editor, a dev
   * server, the plugins and `tactiql check` all report what this returns.
   */
  shown(diagnostics: readonly Diagnostic[]): Diagnostic[] {
    const off = this.config.off ?? new Set<string>();
    const raised = this.config.raised;
    const kept = diagnostics.filter((diagnostic) => {
      if (diagnostic.severity === 'error') return true;
      if (off.has(diagnostic.code)) return false;
      const text = this.analysisOf(diagnostic.file)?.sourceText;
      if (!text || !text.includes('tactiql-ignore')) return true;
      const lines = text.split('\n');
      const ignores = (line: string | undefined) => !!line && new RegExp(`tactiql-ignore\\b[^\\n]*\\b${diagnostic.code}\\b`).test(line);
      return !ignores(lines[diagnostic.line - 2]) && !ignores(lines[diagnostic.line - 1]);
    });
    if (!raised?.size) return kept;
    return kept.map((diagnostic) => (diagnostic.severity !== 'error' && raised.has(diagnostic.code) ? { ...diagnostic, severity: 'error' as const } : diagnostic));
  }

  /**
   * Definitions whose own bodies select the same root fields with the same arguments,
   * computed from their argument the same way, under the same conditions (before what
   * their readers add): the same query written twice. Each would be its own request and
   * cache entry, and fetch what the readers of the other read. Anything that differs
   * (a variable's expression, an `@include`) is a different query, and is not reported.
   */
  /**
   * Two fragments or operations of one name (TACTIQL2001): the first by file and position stands,
   * and each other one is reported, whichever order the modules were checked in.
   */
  private duplicateNames(named: ReadonlyMap<string, readonly { root: OperationIR | FragmentIR; analysis: ModuleAnalysis }[]>,
    elsewhere: (root: OperationIR | FragmentIR) => Pick<Diagnostic, 'related'>): Diagnostic[] {
    const out: Diagnostic[] = [];
    for (const [key, group] of named) {
      const [first, ...others] = [...group].sort((a, b) => (a.root.file < b.root.file ? -1 : a.root.file > b.root.file ? 1 : a.root.start - b.root.start));
      const kind = key.startsWith('fragment:') ? 'Fragment' : 'Operation';
      for (const { root, analysis } of others) {
        // A fragment made twice by one module is one fragment (its places); of operations, each counts.
        if (kind === 'Fragment' && root.file === first!.root.file) continue;
        out.push(Object.assign(analysis.diagnostic('error', codes.duplicateName, root.start, root.end,
          `${kind} "${root.name}" is also produced by ${relative(this.config.root, first!.root.file)}. Rename one of the functions or modules.`, { recipe: 'rename' }), elsewhere(first!.root)));
      }
    }
    return out;
  }

  private duplicateDefinitions(operations: readonly LinkedOperation[]): Diagnostic[] {
    const diagnostics: Diagnostic[] = [];
    const seen = new Map<string, OperationIR[]>();
    const elsewhere = (root: OperationIR) => ({ related: [this.locate(root.file, root.start, root.end, `the definition "${root.definition}"`)] });
    const shape = (set: SelectionSet): string =>
      [...[...set.fields.values()].map((field) => `${field.key}${field.include ? `@${field.include}` : ''}${field.set ? `{${shape(field.set)}}` : ''}`),
        ...[...set.inline].map(([type, inline]) => `...${type}{${shape(inline)}}`),
        ...[...set.spreads.values()].filter((spread) => !this.isDefinitionReader(spread))
          .map((spread) => `...${spread.name}${spread.include ? `@${spread.include}` : ''}`)].sort().join(' ');
    // How each variable is computed from the argument: printed arguments name variables only.
    // Module constants are told apart by declaration: `size` in two modules is two values.
    const computed = (operation: OperationIR, analysis: ModuleAnalysis) =>
      operation.variables.map((variable) =>
        `${variable.name}:${variable.type}=${variable.expr}${variable.default ? `=${variable.default}` : ''}@${analysis.variableOrigin(operation, variable)}`).sort().join(';');
    // Fragments the readers of both bind to other values: one operation could not hold both.
    const compatible = (a: LinkedOperation, b: LinkedOperation) => {
      const one = this.linkBindings.get(a);
      const two = this.linkBindings.get(b);
      if (!one || !two) return false;
      const bound = (env: ReadonlyMap<string, unknown>) => JSON.stringify([...env].sort(([x], [y]) => (x < y ? -1 : 1)));
      const fragmentsOf = (link: NonNullable<typeof one>) =>
        new Set([...link.bindings.keys(), ...[...link.specialized.values()].map((entry) => entry.fragment)]);
      for (const fragment of fragmentsOf(one)) {
        if (!fragmentsOf(two).has(fragment)) continue;
        const left = one.bindings.get(fragment);
        const right = two.bindings.get(fragment);
        if (!left || !right || bound(left) !== bound(right)) return false;
      }
      return true;
    };
    const linkedOf = new Map<OperationIR, LinkedOperation>();
    // What the readers of one select that the readers of the other do not (a hovercard's `bio`, an
    // issue page's `body`): not one query written twice, two kept apart on purpose.
    const selected = new Map<LinkedOperation, Set<string>>();
    const within = (a: LinkedOperation, b: LinkedOperation) => {
      const paths = (linked: LinkedOperation) => {
        let known = selected.get(linked);
        if (!known) selected.set(linked, (known = selectedPaths(linked.document)));
        return known;
      };
      const big = paths(b);
      return [...paths(a)].every((path) => big.has(path));
    };
    // In the order of the source, by file and then position: the first of two is kept, whichever
    // order the program lists its files in (which an edit can change).
    const definitions = operations.flatMap((linked) => {
      const operation = this.analyze(linked.file)?.operations.find((candidate) => candidate.name === linked.name);
      return operation?.definition && operation.set.fields.size ? [{ linked, operation }] : [];
    }).sort((a, b) => (a.operation.file < b.operation.file ? -1 : a.operation.file > b.operation.file ? 1 : a.operation.start - b.operation.start));
    for (const { linked, operation } of definitions) {
      const analysis = this.analyze(operation.file)!;
      // A definition with an error is reported for that first.
      if (analysis.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start >= operation.start && diagnostic.end <= operation.end)) continue;
      linkedOf.set(operation, linked);
      const key = `${shape(operation.set)}|${computed(operation, analysis)}`;
      const earlier = seen.get(key) ?? [];
      // Combining them would change what is fetched, or not compile: not the same query.
      const other = earlier.find((candidate) => compatible(linkedOf.get(candidate)!, linked) &&
        (within(linked, linkedOf.get(candidate)!) || within(linkedOf.get(candidate)!, linked)));
      if (!other) {
        seen.set(key, [...earlier, operation]);
        continue;
      }
      // Two definitions of one name in different modules are told apart by their module: by its file name, or by its path
      // from the project's root where the file names are the same too (features/inbox/queries.ts, features/archive/queries.ts).
      const same = operation.definition === other.definition;
      const apart = basename(operation.file) !== basename(other.file);
      const moduleOf = (file: string) => (apart ? basename(file) : relative(this.config.root, file).split(sep).join('/'));
      const self = `"${operation.definition}"${same ? ` of ${moduleOf(operation.file)}` : ''}`;
      const kept = `"${other.definition}"${same ? ` of ${moduleOf(other.file)}` : ''}`;
      diagnostics.push(Object.assign(analysis.diagnostic('warning', codes.duplicateDefinition, operation.start, operation.end,
        `The definition ${self} asks the server for the same root fields, with the same arguments computed the same way from ` +
        `its argument, as ${kept}: one query written twice, two requests and two cache entries. Keep ${kept}: run it where ` +
        `${self} runs (startQuery(${other.definition}, arg), api.preload(${other.definition}, arg)), compute what ${self} ` +
        `returns from its result there, and delete ${self}.`), elsewhere(other)));
    }
    return diagnostics;
  }

  /** Whether a spread is what a reader of a definition reads from it (a consumer fragment), not the definition's own. */
  private isDefinitionReader(spread: SpreadNode): boolean {
    const analysis = this.analyze(spread.file);
    const fragment = analysis?.fragments.get(spread.name);
    return !!fragment && !!analysis!.ownerOf(fragment).definition;
  }

  /**
   * The operations of other modules that reads of these modules are part of: the query
   * of a hook whose data they read, and so on (see `dependentsOf`).
   */
  operationsFedBy(files: readonly string[]): LinkedOperation[] {
    const canonical = new Set(files.map((file) => this.analyze(file)?.file ?? file));
    const out = new Set<LinkedOperation>();
    for (const file of canonical) {
      for (const dependent of this.dependentsOf(file)) {
        if (canonical.has(dependent)) continue;
        for (const operation of this.analyze(dependent)?.operations ?? []) {
          const linked = this.link(operation);
          if (!linked.derived && linked.fragments.some((fragment) => canonical.has(fragment.file))) out.add(linked);
        }
      }
    }
    return [...out];
  }
}
