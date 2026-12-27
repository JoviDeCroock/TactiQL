/**
 * One state of the program (`bind`): what is kept from the one before, and the fields other modules read on a type.
 */
import { basename, relative } from 'node:path';
import '../analysis/analysis-frames.ts';
import { TypeFacts } from '../checker/facts.ts';
import { forgetWalks } from '../reports/scope.ts';
import { operationDirectivesOf } from '../schema/directives.ts';
import { abstractResultTypes, mutationResultTypes, namedResultTypes, wholeLists } from '../link/query-places.ts';
import { afterMutation, carriedFields, declaredStable } from '../link/refetch-rule.ts';
import { createSelectionSet, type OperationIR } from '../ir.ts';
import { Linker, type LinkHost, type LinkResult } from '../link/link.ts';
import { currentFrame, entered, ownFrame, within } from '../checker/text-reads.ts';
import { type LinkedOperation, fieldsOn, indexReads, CARRIED, mergeEntities } from './compiler-types.ts';
import { Analyses } from './analyses.ts';

export abstract class Snapshots extends Analyses {
  protected bind(): void {
    this.generation++;
    // Until the update that made this snapshot knows its edit for less (`noteEdit`).
    this.everythingAt = this.generation;
    const { config } = this;
    const project = this.snapshot.getConfiguredProject(config.tsconfig) ?? this.snapshot.getProjects()[0];
    if (!project) throw new Error(`tactiql: could not load the TypeScript project at ${config.tsconfig}.`);
    this.program = project.program;
    // What a walk up from a fragment found (scope.ts) is of the program before.
    forgetWalks(this);
    this.filesInSnapshot = undefined;
    this.programNames = undefined;
    this.wrapsRuntime = undefined;
    this.onDiskLinks = undefined;
    this.snapshotData.clear();
    this.ownInSnapshot.clear();
    this.checksInSnapshot.clear();
    this.questions.texts.clear();
    this.questions.entered.clear();
    this.sourcesInSnapshot = undefined;
    this.moduleNames = undefined;
    this.naming = undefined;
    this.baseNameKeys.clear();
    this.strangerNames.clear();
    this.packageDirs.clear();
    this.manifests.clear();
    this.manifestsInSnapshot = undefined;
    this.formMakers.clear();
    this.packageClones.clear();
    this.checker = project.checker;
    this.languageService = project.languageService;
    const generated = within(ownFrame(), () => this.program.getSourceFile(config.output));
    if (!generated) {
      throw new Error(`tactiql: the generated schema module ${config.output} is not part of ${config.tsconfig}. Add it to "include".`);
    }
    this.generatedPath = generated.path;
    this.refuseOwnPackages();
    this.facts = new TypeFacts(this.backend, this.api, this.checker, this.schema, this.generatedPath);
    this.analyses.clear();
    this.links.clear();
    this.tsconfigs = undefined;
    this.listReads.clear();
    this.binders.clear();
    this.contextFunctions.clear();
    this.callSites.clear();
    this.usages.clear();
    this.namingFunctions.clear();
    this.keptFunctions.clear();
    this.returnedUses.clear();
    this.planReads.clear();
    this.testModules.clear();
    this.consumers.clear();
    this.providers.clear();
    this.listWriters.clear();
    this.mapUses.clear();
    this.memberIndex.clear();
    this.implementationCache.clear();
    this.writesCache.clear();
    this.testFiles.clear();
    this.exportTables.clear();
    // What the server ran before this change, to tell which modules report something else now (see `affectedBy`).
    if (this.serverGraph) this.serverSignatures = this.serverGraph.signatures();
    this.serverGraph = undefined;
    this.closures.clear();
    this.unresolved.clear();
    this.reverseImports = undefined;
    this.analysisUses.clear();
    this.linkUses.clear();
    this.questionFrames.clear();
    this.carriedInSnapshot.clear();
    // (An update records what these were made from before it binds; bound again after a failure, their frames are gone.)
    this.queryFields.takeAnalysed();
    this.outputUses.clear();
    this.unattributed.clear();
    this.indexFresh = false;
    this.keyFields.clear();
    this.keyFragments.clear();
    this.canTake.clear();
    const host: LinkHost = {
      schema: this.schema.schema,
      operationDirectives: operationDirectivesOf(this.schema, this.config.operationDirectives),
      fragmentOf: (spread) => {
        this.linkUsesOf()?.analyses.add(spread.file);
        return this.analyze(spread.file)?.fragments.get(spread.name);
      },
      clonedByPackages: (spread, written) => {
        this.linkUsesOf()?.analyses.add(spread.file);
        return this.clonedByPackages(spread, written);
      },
      inProject: (file) => {
        this.linkUsesOf()?.analyses.add(file);
        return !!this.analyze(file);
      },
      failed: (file) => {
        this.linkUsesOf()?.analyses.add(file);
        return !!this.analyze(file)?.diagnostics.some((diagnostic) => diagnostic.severity === 'error');
      },
      relative: (file) => relative(this.config.root, file),
      position: (file, offset) => {
        const at = this.analysisOf(file)?.diagnostic('error', '', offset, offset, '');
        return at ? `${basename(file)}:${at.line}:${at.column}` : basename(file);
      },
      keyFields: (type) => this.keyFieldsOf(type),
      keyFragments: (type) => this.keyFragmentsOf(type),
      // What a module's key plan reads (see `Linker.plan`): its roots, and the fragments it spreads.
      rootsOf: (file) => {
        this.linkUsesOf()?.analyses.add(file);
        const analysis = this.analyze(file);
        return analysis ? [...analysis.operations, ...analysis.fragments.values()] : [];
      },
      textOf: (file, start, end) => {
        this.linkUsesOf()?.analyses.add(file);
        return this.analysisOf(file)?.sourceText.slice(start, end) ?? '';
      },
      functionOf: (fragment) => {
        this.linkUsesOf()?.analyses.add(fragment.file);
        return this.analyze(fragment.file)?.ownerOf(fragment).function;
      },
      keyParameter: (fragment, keys) => {
        this.linkUsesOf()?.analyses.add(fragment.file);
        const analysis = this.analyze(fragment.file);
        const parameter = analysis?.keyParameter(fragment);
        if (!analysis || !parameter) return { cause: 'whole', why: `${fragment.name} is not part of the project` };
        return 'reason' in parameter ? { cause: parameter.cause, why: parameter.reason } : analysis.keyReadsProblem(fragment, keys);
      },
      ...(this.config.keyFields.length ? {
        sharedFields: (type: string) => this.sharedFields(type),
        // A mutation linked with what a list's stableUnder asks it to carry (`linkCarrying`) shares those fields alone.
        sharesResult: (kind: 'mutation' | 'subscription') => this.config[`${kind}Results`] === 'shared' || this.carrying !== undefined,
      } : {}),
      readsOn: (type: string) => this.readsOn(type),
      argumentsRead: (type: string, entry: string) => {
        entered(fieldsOn(type));
        return indexReads(() => this.queryFields.argumentsOf(type, entry, () => this.schemaModules(), (file) => this.analyze(file)));
      },
    };
    this.linker = new Linker(host);
    this.appLinker = new Linker({
      ...host,
      fragmentOf: (spread) => {
        const fragment = host.fragmentOf(spread);
        if (!fragment) return fragment;
        // Whether a test module is only imported by tests: its importers say.
        if (this.isTest(fragment.file)) this.linkUsesOf()?.importers.add(fragment.file);
        if (!this.testOnly(fragment.file)) return fragment;
        let empty = this.emptied.get(fragment);
        if (!empty) {
          empty = { ...fragment, set: createSelectionSet(fragment.on), arguments: [], ambient: [] };
          this.emptied.set(fragment, empty);
          this.standIns.set(empty, fragment);
        }
        return empty;
      },
      leftOut: (fragment) => this.standIns.has(fragment),
    });
  }

  /** The argumentless fields that queries and fragments read, used to fill mutation and subscription results. */
  sharedFields(type: string): readonly string[] {
    // What every query and fragment of the project reads on the type (see `projectQueries`).
    entered(fieldsOn(type));
    if (this.carrying) return this.carrying.get(type) ?? [];
    return indexReads(() => this.queryFields.fieldsOf(type, () => this.schemaModules(), (file) => this.analyze(file)));
  }

  /**
   * Every field queries and fragments read on a type, those with arguments as `name(args)`: what
   * an optimistic value written whole selects below it (see `Linker`'s `optimisticValues`).
   */
  readsOn(type: string): readonly string[] {
    entered(fieldsOn(type));
    return indexReads(() => this.queryFields.entriesOf(type, () => this.schemaModules(), (file) => this.analyze(file)));
  }

  /**
   * Links an operation. With urql's document cache (no Graphcache in the project), a mutation
   * whose call leaves the refetch to the cache carries for other queries only what leaves one
   * of them alone after it (`carriedFields`): it is linked once without those fields, the rule
   * is run for every query of the project on that result, and linked again with the fields of
   * the queries that the result's fields would spare a request. A field for a query asked again
   * all the same would only grow the document, and a screen's edit would change it.
   * Graphcache keeps no query's copy: a field the result carries is what updates every screen
   * that shows it, so there a result carries what any query reads, as a subscription's event
   * does (it asks nothing again), and a call with its own `refetch`.
   *
   * With `mutationResults: 'own'` only the queries that declare `stableUnder` are looked at:
   * "leave my list alone after a change of these fields" is asked of the mutations by the list's
   * author, and takes a result with every field the list shows.
   */
  protected linkCarrying(operation: OperationIR, link: (carrying: ReadonlyMap<string, readonly string[]> | undefined) => LinkResult): LinkResult {
    this.lastCarried = undefined;
    const refetch = operation.refetch?.kind ?? 'none';
    if (operation.operation !== 'mutation' || !this.config.keyFields.length ||
      (refetch !== 'none' && refetch !== 'unknown') || this.graphcache()) return link(undefined);
    const first = link(new Map());
    if (first.problems.length) return first;
    const entities = mergeEntities(first.entities, operation.entities);
    // Every query of the project, asked in a frame of its own: the link owes what they carry (`CARRIED`), not every file.
    entered(CARRIED);
    const fields = indexReads(() => this.carriedBy(first, entities));
    const result = fields.size ? link(fields) : first;
    this.lastCarried = { first, entities, fields };
    const frame = currentFrame()?.id;
    if (frame) {
      let records = this.carriedInSnapshot.get(frame);
      if (!records) this.carriedInSnapshot.set(frame, (records = []));
      records.push(this.lastCarried);
    }
    return result;
  }

  /** What a mutation's first document (without fields for other queries) carries for them (see `linkCarrying`). */
  protected carriedBy(first: LinkResult, entities: LinkedOperation['entities']): ReadonlyMap<string, readonly string[]> {
    if (!entities) return new Map();
    const shared = this.config.mutationResults === 'shared';
    // Without `shared`, only a list whose author wrote a `stableUnder` has a mutation carry anything for it.
    const { queries: all, starts } = shared ? { queries: this.projectQueries(), starts: new Map<never, never>() } : this.stableQueries();
    if (!all.length) return new Map();
    const itemFields = this.itemFields(all);
    const rows = afterMutation(entities, first.typenames, all, mutationResultTypes(this.schema, first.document, entities),
      namedResultTypes(this.schema, first.document, entities), abstractResultTypes(this.schema, first.document, entities), itemFields,
      wholeLists(this.schema, first.document, entities));
    return new Map([...carriedFields(shared ? rows : rows.filter((row) => declaredStable(row, starts)), itemFields)].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([type, names]) => [type, [...names].sort()]));
  }
}
