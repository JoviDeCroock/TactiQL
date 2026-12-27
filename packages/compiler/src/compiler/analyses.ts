/**
 * The analysis of each module, and the host through which it asks about others (`hostFor`).
 */
import { isInterfaceType, isObjectType, print } from 'graphql';
import { basename } from 'node:path';
import '../analysis/analysis-frames.ts';
import { ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import { type AnalysisHost, type FnNode } from '../analysis/analysis-types.ts';
import { type Entry, type OpaqueRun, type Passed, type Returned } from '../analysis/analysis-results.ts';
import { CLONE } from '../analysis/analyze-tables.ts';
import { type Ast, type Sync } from '../checker/backend.ts';
import { CheckerEnded, checkerFailureMessage, checkerFailureOf } from '../checker/checker-failure.ts';
import { during } from '../shared/doing.ts';
import { type RelatedLocation } from '../diagnostics/diagnostics.ts';
import { type FieldWrites } from '../analysis/field-writes.ts';
import { type AmbientWrite, type FragmentIR, type RootIR, type SpreadNode } from '../ir.ts';
import { type TestReadsHost } from '../project/test-reads.ts';
import { within, type ReadFrame } from '../checker/text-reads.ts';
import { type Uses, newUses, frameOf, CheckCancelled } from './compiler-types.ts';
import { Dependents } from './dependents.ts';

export abstract class Analyses extends Dependents {
  /** What a module's key plan reads (see `Linker.plan`), as the module's dependencies (in `SiteKeys`). */
  protected abstract recordKeyPlan(analysis: ModuleAnalysis, uses?: Uses): void;
  /** Stops a check that is cancelled (`CheckOptions`) (in `Compiler`). */
  protected abstract checkpoint(): void;

  protected analysisOf(file: string): ModuleAnalysis | undefined {
    let analysis = this.analyses.get(file);
    if (analysis === undefined) {
      analysis = within(this.analysisFrame(file), () => {
        const sourceFile = this.program.getSourceFile(file);
        return sourceFile && sourceFile.path !== this.generatedPath ? new ModuleAnalysis(this.hostFor(sourceFile.fileName), sourceFile, this.writeCycles) : null;
      });
      this.analyses.set(file, analysis);
      if (analysis && analysis.file !== file) this.analyses.set(analysis.file, analysis);
    }
    return analysis ?? undefined;
  }

  /**
   * The compiler as one module's analysis sees it: everything it learns of other modules
   * comes through here, and is recorded as what the module's output depends on (see
   * `dependencyOf`). A new way for an analysis to look at other modules is a new method
   * of `AnalysisHost`, which this object must then say the dependency of.
   */
  /** The frame of a module's analysis: what it reads of other files is recorded in its uses. */
  private analysisFrame(file: string): ReadFrame {
    let uses = this.analysisUses.get(file);
    if (!uses) this.analysisUses.set(file, (uses = newUses()));
    return frameOf(uses, file, file);
  }

  /** The frame of a module's output, besides its analysis and links: its compiled code (`transform`) and its own diagnostics (`ownDiagnostics`). */
  protected outputFrame(file: string): ReadFrame {
    let uses = this.outputUses.get(file);
    if (!uses) this.outputUses.set(file, (uses = newUses()));
    return frameOf(uses, `output:${file}`, file);
  }

  private hostFor(file: string): AnalysisHost {
    const compiler = this;
    let uses = this.analysisUses.get(file);
    if (!uses) this.analysisUses.set(file, (uses = newUses()));
    const { analyses, importers } = uses;
    const fileOf = (node: Ast.Node) => node.getSourceFile().fileName;
    const host: AnalysisHost = {
      frame: frameOf(uses, file, file),
      frameOfQuestion: (question) => {
        const id = `${question}@${file}`;
        let frame = compiler.questionFrames.get(id);
        if (!frame) {
          compiler.questionFrames.set(id, (frame = { id, file, analysis: true, texts: new Set(), entered: new Set() }));
          // A question answered may add to what the module's analysis holds (a field to one of its selections).
          uses.entered.add(id);
        }
        return frame;
      },
      // The schema, the checker of the program and the config: every module depends on them.
      get backend() { return compiler.backend; },
      get checker() { return compiler.checker; },
      get schema() { return compiler.schema; },
      get facts() { return compiler.facts; },
      get generatedPath() { return compiler.generatedPath; },
      get generatedFile() { return compiler.generatedFile; },
      get signals() { return compiler.signals; },
      batch: (requests) => compiler.batch(requests),
      locate: (at, start, end, message) => compiler.locate(at, start, end, message),
      // A module's name depends on the paths of the project's files of its base name.
      moduleName: (target) => {
        uses.baseNames.add(compiler.baseNameKey(target));
        return compiler.moduleNameFor(target);
      },
      position: (node) => compiler.position(node),
      identityOf: (type) => compiler.identityOf(type),
      keyFieldsOf: (type) => compiler.keyFieldsOf(type),
      refetchFieldOf: (type) => compiler.refetchFieldOf(type),
      keyless: (type) => compiler.keyless(type),
      // From the program's file names and package.json files, per snapshot: a change of either makes a new snapshot.
      formImports: (from, specifiers) => compiler.formImports(from, specifiers),
      // What another module's analysis says of its own functions and values.
      entryFor: (fn) => (analyses.add(fileOf(fn)), compiler.entryFor(fn)),
      summaryFor: (fn) => (analyses.add(fileOf(fn)), compiler.summaryFor(fn)),
      fieldWritesFor: (fn) => (analyses.add(fileOf(fn)), compiler.fieldWritesFor(fn)),
      renderWritesFor: (fn) => (analyses.add(fileOf(fn)), compiler.renderWritesFor(fn)),
      opaqueFor: (fn, depth) => (analyses.add(fileOf(fn)), compiler.opaqueFor(fn, depth)),
      liveOf: (declaration) => (analyses.add(fileOf(declaration)), compiler.liveOf(declaration)),
      computedOf: (declaration) => {
        analyses.add(fileOf(declaration));
        const fn = compiler.computedOf(declaration);
        if (fn) analyses.add(fileOf(fn));
        return fn;
      },
      // Searches of the modules that can name something: they change with any module that
      // imports its module, and what each one found says, with that module's dependencies.
      consumersOf: (fn) => {
        importers.add(fileOf(fn));
        const found = compiler.consumersOf(fn);
        for (const consumer of found) analyses.add(consumer.file);
        return found;
      },
      contextReadersOf: (declaration) => {
        importers.add(fileOf(declaration));
        const found = compiler.contextReadersOf(declaration);
        for (const reader of found) analyses.add(reader.file);
        return found;
      },
      contextProvidersOf: (declaration) => {
        importers.add(fileOf(declaration));
        const found = compiler.contextProvidersOf(declaration);
        for (const provider of found) analyses.add(provider);
        return found;
      },
      bindersOf: (fn, index, path, forResult) => {
        importers.add(fileOf(fn));
        const found = compiler.bindersOf(fn, index, path, forResult);
        for (const bound of found.fns) analyses.add(fileOf(bound));
        return found;
      },
      listWriter: (variable, elsewhere) => {
        importers.add(fileOf(variable));
        const found = compiler.listWriter(variable, elsewhere);
        if (found) analyses.add(fileOf(found));
        return found;
      },
      // A use of an exported const Map that is not a read: in any module that can name it, or
      // that loads its module with import() or require() (importers of its module).
      mapUse: (variable) => {
        importers.add(fileOf(variable));
        return compiler.mapUse(variable);
      },
      // What an imported const holds, asked of its module (whose own lookups are recorded for it).
      heldValues: (variable, name, depth) => compiler.heldValues(variable, name, depth),
      contextFunctionsOf: (declaration, path) => {
        importers.add(fileOf(declaration));
        for (const provider of compiler.contextProvidersOf(declaration)) analyses.add(provider);
        return passed(compiler.contextFunctionsOf(declaration, path));
      },
      // The modules writing a member of the name, and any that starts to (see `writesMember`).
      // Each one's type, which decides whether the receiver's type admits it, is of its imports
      // too (a class whose member's type another module declares): as `implementationsByType` records.
      membersNamed: (name) => {
        uses.names.add(name);
        const found = compiler.membersNamed(name);
        for (const member of found) analyses.add(fileOf(member.member));
        return found;
      },
      clonedProps: () => {
        uses.names.add(CLONE);
        // (A clone only tests make reaches no element of the app; the test files it is asked of are importers, as below.)
        const inTest = compiler.testOnlyForDispatch(file);
        const files = new Set(compiler.membersNamed(CLONE).map((each) => fileOf(each.member)).filter((each) => {
          if (compiler.isTest(each)) importers.add(each);
          return inTest || !compiler.testOnlyForDispatch(each);
        }));
        for (const each of files) analyses.add(each);
        return compiler.clonedProps(files);
      },
      memberFunctions: (member) => {
        analyses.add(fileOf(member.member));
        return passed(compiler.memberFunctions(member));
      },
      // Another module's answer for the same member and type: what computing it used
      // (`membersNamed`, `memberFunctions`, `testOnly`), which a module taking it from here did not ask.
      implementationsByType: {
        get: (key, name, compute) => {
          if (!compiler.implementationCache.has(key)) return compiler.implementationCache.get(key, compute);
          uses.names.add(name);
          if (compiler.isTest(file)) importers.add(file);
          for (const member of compiler.membersNamed(name)) {
            analyses.add(fileOf(member.member));
            if (compiler.isTest(fileOf(member.holder))) importers.add(fileOf(member.holder));
          }
          const { value, partial } = compiler.implementationCache.get(key, compute);
          return { value: value && passed(value), partial };
        },
      },
      // Whether only test files import it (never, for a file not named as a test): a module
      // that starts importing it is one of its importers.
      testOnlyForDispatch: (file) => {
        if (compiler.isTest(file)) importers.add(file);
        return compiler.testOnlyForDispatch(file);
      },
      // The fix that turns signals on edits the config file, which every module depends on.
      signalsFix: () => compiler.signalsFix(),
      // Searches of every call of a function: they change with any module that can name it
      // (one that starts calling it, or passes another key), and what each call says.
      keysPassed: (fn, index) => {
        importers.add(fileOf(fn));
        const callers = new Set<string>();
        const keys = compiler.keysPassed(fn, index, callers);
        for (const caller of callers) analyses.add(caller);
        return keys;
      },
      returnedUse: (fn) => {
        importers.add(fileOf(fn));
        return compiler.returnedUse(fn);
      },
      resultCalled: (fn) => {
        importers.add(fileOf(fn));
        return compiler.resultCalled(fn);
      },
      returnedValues: (fn, name, depth) => (analyses.add(fileOf(fn)), compiler.returnedValues(fn, name, depth)),
      genericEffectsFor: (fn, index, items, depth, called) => (analyses.add(fileOf(fn)), compiler.genericEffectsFor(fn, index, items, depth, called)),
      looseEffectsFor: (fn, index, path, items, depth) => (analyses.add(fileOf(fn)), compiler.looseEffectsFor(fn, index, path, items, depth)),
      functionsNaming: (declaration) => {
        importers.add(fileOf(declaration));
        const found = compiler.functionsNaming(declaration);
        for (const fn of found) analyses.add(fileOf(fn));
        return found;
      },
      functionsKept: (origins) => {
        const found = compiler.functionsKept(origins, compiler.testOnlyForDispatch(file));
        for (const each of found.searched) importers.add(each);
        for (const each of found.asked) analyses.add(each);
        return found;
      },
      handedOnFor: (fn) => (analyses.add(fileOf(fn)), compiler.handedOnFor(fn)),
      // Asked after `membersNamed` for the same name, which records the modules writing one.
      writesByType: compiler.writesByType,
      // A module a loader names (`lazy(() => import('./X'))`): what it exports is read from it.
      exportsNamed: (target, name) => (analyses.add(target), compiler.exportsNamed(target, name)),
    };
    /** Functions handed on: what their modules' analyses say of them. */
    const passed = (found: Passed): Passed => {
      for (const fn of found.fns) analyses.add(fileOf(fn));
      for (const param of found.params) analyses.add(fileOf(param.fn));
      return found;
    };
    return host;
  }

  /** What linking the operation being linked uses, recorded for its module. */
  protected linkUsesOf(): Uses | undefined {
    return this.linking === undefined ? undefined : this.usesOf(this.linking);
  }

  /** What linking this module's operations read of other modules (see `linkUses`). */
  protected usesOf(file: string): Uses {
    let uses = this.linkUses.get(file);
    if (!uses) this.linkUses.set(file, (uses = newUses()));
    return uses;
  }

  /**
   * The compiler as the test-reads check sees it, recording what it reads for the module
   * being linked: the analyses it walks (test fragments' sets, which the app's document left
   * out, and the app components they render), whether a module is a test only tests import
   * (its importers), and the key plans of the roots it asks about.
   */
  protected testReadsHost(): TestReadsHost {
    const uses = () => this.linkUsesOf();
    const plan = (root: RootIR) => {
      const recording = uses();
      const analysis = this.analyze(root.file);
      if (recording && analysis) this.recordKeyPlan(analysis, recording);
    };
    return {
      testOnly: (file) => {
        if (this.isTest(file)) uses()?.importers.add(file);
        return this.testOnly(file);
      },
      analyze: (file) => {
        uses()?.analyses.add(file);
        return this.analyze(file);
      },
      siteKeys: (root, spread) => {
        plan(root);
        return this.siteKeys(root, spread);
      },
      passesOn: (spread, child, root) => {
        uses()?.analyses.add(child.file);
        plan(root);
        return this.passesOn(spread, child, root);
      },
      termsOf: (spread, child, root) => {
        uses()?.analyses.add(child.file);
        plan(root);
        return this.linker.termsOf(spread, child, root);
      },
      defaultOf: (type, field, argument) => {
        const owner = this.schema.schema.getType(type);
        const arg = isObjectType(owner) || isInterfaceType(owner) ? owner.getFields()[field]?.args.find((each) => each.name === argument) : undefined;
        return arg?.astNode?.defaultValue && print(arg.astNode.defaultValue);
      },
    };
  }

  /**
   * The keys of its own a spread of a module's root reads under (see `KeyPlan` in link.ts),
   * where it is, and why: the read of another site on the same object. With `outer`, a
   * spread that passes the values of a site with keys on (any depth) reads under those.
   */
  siteKeys(root: RootIR, spread: SpreadNode): { renames: ReadonlyMap<string, string>; site: string; why: string } | undefined {
    const plan = this.linker.plan(root.file);
    const renames = plan.keyed.get(spread);
    if (!renames) return undefined;
    const position = (at: number) => {
      const place = this.analyze(root.file)?.diagnostic('error', '', at, at, '');
      return place ? `${basename(root.file)}:${place.line}:${place.column}` : basename(root.file);
    };
    const other = plan.against.get(spread);
    return {
      renames,
      site: position(spread.start),
      why: other ? `${other.field} is read on the same object at ${position(other.start)}` : 'another site reads the same fields on the same object',
    };
  }

  /** Whether a spread passes values of the root it is in on to its fragment (see `KeyPlan` in link.ts). */
  passesOn(spread: SpreadNode, child: FragmentIR, root: RootIR): boolean {
    return this.linker.forwards(spread, child, root);
  }

  /**
   * Analyzes one module: its operations, fragments and diagnostics. One that fails part way (the checker fails on a
   * request, or tactiql throws) leaves what it learned incomplete, in it and in the modules it looked into: the outermost
   * `analyze` then drops it all (see `analysisFailed`), and an analysis running inside it fails with it.
   */
  analyze(file: string): ModuleAnalysis | undefined {
    const analysis = this.analysisOf(file);
    if (!analysis) return undefined;
    if (this.cancelled) this.checkpoint();
    this.analyzing++;
    this.running.push(analysis);
    try {
      return analysis.run();
    } catch (error) {
      // Cancelled: what was under way is dropped already (`checkpoint`).
      if (error instanceof CheckCancelled) throw error;
      // The checker's process ended: nothing is asked again, so nothing is dropped; the innermost module is where it was.
      if (error instanceof CheckerEnded) throw during({ task: 'analysing', file, ...this.placeOf(analysis) }, () => { throw error; });
      if (this.analyzing > 1) throw error;
      return this.analysisFailed(file, analysis, error);
    } finally {
      this.analyzing--;
      this.running.pop();
    }
  }

  /** The line and column an analysis last asked the checker about. */
  private placeOf(analysis: ModuleAnalysis): { line: number; column: number } {
    const at = analysis.failurePlace();
    const { line, column } = analysis.diagnostic('error', '', at.start, at.start, '');
    return { line, column };
  }

  /**
   * After a module's analysis threw. Everything derived from the checker is dropped (`bind`: the analyses of every module,
   * links, the facts of types), so nothing half done is ever used again. A panic of the checker (TACTIQL2009, see
   * `checker-failure.ts`) is then the module's result, kept until the next `update` (a session's next change), which
   * analyses it again from the start; any other error is tactiql's own, thrown with the module and the place.
   */
  private analysisFailed(file: string, analysis: ModuleAnalysis, error: unknown): ModuleAnalysis {
    const failure = checkerFailureOf(error);
    const at = analysis.failurePlace();
    const place = this.placeOf(analysis);
    this.bind();
    if (!failure) throw during({ task: 'analysing', file, ...place }, () => { throw error; });
    const sourceFile = this.program.getSourceFile(analysis.file) ?? this.program.getSourceFile(file)!;
    const debug = !!process.env.TACTIQL_DEBUG && process.env.TACTIQL_DEBUG !== '0';
    const failed = new ModuleAnalysis(this.hostFor(sourceFile.fileName), sourceFile, this.writeCycles).markFailed(at, checkerFailureMessage(failure, debug));
    this.analyses.set(file, failed);
    if (failed.file !== file) this.analyses.set(failed.file, failed);
    return failed;
  }

  entryFor(fn: FnNode): Entry | undefined {
    return this.analysisOf(fn.getSourceFile().fileName)?.entryOf(fn);
  }

  /** A second location for a diagnostic, with its line and column. */
  moduleName(file: string): string {
    return this.moduleNameFor(file);
  }

  locate(file: string, start: number, end: number, message: string): RelatedLocation {
    const at = this.analysisOf(file)?.diagnostic('error', '', start, end, '');
    return { file, start, end, line: at?.line ?? 1, column: at?.column ?? 1, message };
  }

  summaryFor(fn: FnNode): readonly Returned[] {
    return this.analysisOf(fn.getSourceFile().fileName)?.summaryOf(fn) ?? [];
  }

  batch<T>(requests: readonly Generator<unknown, T, never>[]): T[] {
    if (!requests.length) return [];
    return this.api.batch(...(requests as unknown as Parameters<Sync.API['batch']>)) as T[];
  }

  fieldWritesFor(fn: FnNode): FieldWrites {
    return this.analysisOf(fn.getSourceFile().fileName)?.fieldWrites(fn) ?? { writes: [], callsNow: [] };
  }

  renderWritesFor(fn: FnNode): readonly AmbientWrite[] {
    return this.analysisOf(fn.getSourceFile().fileName)?.renderWrites(fn) ?? [];
  }

  opaqueFor(fn: FnNode, depth: number): OpaqueRun {
    // A function no module analysis has: out of sight.
    return this.analysisOf(fn.getSourceFile().fileName)?.runsOpaque(fn, depth) ?? { opaque: true };
  }
}
