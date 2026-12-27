/**
 * What the project's queries ask, as mutations need it: what is refetched after one, and the items its lists hold.
 */
import '../analysis/analysis-frames.ts';
import type { Steps } from '../shared/steps.ts';
import { selectedOn, selectionsOn, wholeLists } from '../link/query-places.ts';
import { afterMutation, afterMutationGraphcache, keptAfter, type AfterMutation, type KeptAfter, type MutationAsk, type MutationCache } from '../link/refetch-rule.ts';
import { type OperationIR, type RootIR, type SelectionSet } from '../ir.ts';
import { type LinkResult } from '../link/link.ts';
import { entered, WHOLE_PROJECT } from '../checker/text-reads.ts';
import { type LinkedOperation, type ListRead, type Source, sameCarried, indexReads, readersOf } from './compiler-types.ts';
import { ProjectFiles } from './project-files.ts';

export abstract class ProjectQueries extends ProjectFiles {
  /** The argumentless fields that queries and fragments read, used to fill mutation and subscription results (in `Snapshots`). */
  abstract sharedFields(type: string): readonly string[];
  /** Every field queries and fragments read on a type, those with arguments as `name(args)` (in `Snapshots`). */
  abstract readsOn(type: string): readonly string[];
  /** What a mutation's first document (without fields for other queries) carries for them (see `linkCarrying`) (in `Snapshots`). */
  protected abstract carriedBy(first: LinkResult, entities: LinkedOperation['entities']): ReadonlyMap<string, readonly string[]>;
  /** Resolves the fragments an operation spreads, across modules, into one document (in `Linking`). */
  abstract link(operation: OperationIR): LinkedOperation;
  /** The modules the index of reads by type analyses when it is next asked (`sharedFields`), analysed one a step (in `Compiler`). */
  abstract sharedFieldsSteps(): Steps<void>;
  /** The modules a type of the schema can be in (see `CallerIndex.schemaRegion`), in the order of `sourceFiles`; every module where imports do not tell (in `Compiler`). */
  abstract schemaModules(): readonly string[];

  /** Whether the project runs on Graphcache: the config says so. */
  graphcache(): boolean {
    return !!this.config.graphcache;
  }

  /**
   * What each of these queries does after the mutation, by the rule of the project's cache:
   * urql's document cache (`afterMutation`) or Graphcache (`afterMutationGraphcache`). What
   * `tactiql print`, the snapshot and the request log's checks say.
   */
  afterMutation(operation: LinkedOperation, queries: readonly LinkedOperation[]): { readonly cache: MutationCache; readonly rows: AfterMutation[] } {
    const { cache, rows } = this.afterMutationRows(operation, queries);
    // Narrowing has the result carry what other queries read only where results are shared with them.
    return { cache, rows: this.config.mutationResults === 'shared' ? rows : rows.map(({ narrow: _, ...row }) => row) };
  }

  private afterMutationRows(operation: LinkedOperation, queries: readonly LinkedOperation[]): { readonly cache: MutationCache; readonly rows: AfterMutation[] } {
    if (this.graphcache()) {
      const byName = new Map(queries.map((query) => [query.name, query]));
      const selections = (name: string, type: string) => {
        const query = byName.get(name);
        return query ? selectionsOn(this.schema, query.document, type, (each) => this.identityOf(each)) : undefined;
      };
      return {
        cache: 'graphcache',
        rows: afterMutationGraphcache(operation.entities, operation.typenames, queries, operation.directResultTypes ?? [], operation.abstractResultTypes ?? [], selections,
          wholeLists(this.schema, operation.document, operation.entities)),
      };
    }
    return {
      cache: 'document',
      rows: afterMutation(operation.entities, operation.typenames, queries, operation.directResultTypes, operation.namedResultTypes, operation.abstractResultTypes, this.itemFields(queries),
        wholeLists(this.schema, operation.document, operation.entities)),
    };
  }

  /** The queries a call with its own `refetch` leaves showing what its result does not have (see `keptAfter`). */
  keptAfter(operation: LinkedOperation, queries: readonly LinkedOperation[], asks: readonly MutationAsk[]): KeptAfter[] {
    const byName = new Map(queries.map((query) => [query.name, query]));
    return keptAfter(operation, asks, (name, type) => {
      const query = byName.get(name);
      return query && selectionsOn(this.schema, query.document, type, (each) => this.identityOf(each));
    });
  }

  /** What each of these queries selects on objects of a type, as a feed's items (see `selectedOn`), by the query's name. */
  itemFields(queries: readonly LinkedOperation[]): (query: string, type: string) => readonly string[] | undefined {
    const byName = new Map(queries.map((query) => [query.name, query]));
    return (name, type) => {
      const query = byName.get(name);
      return query ? selectedOn(this.schema, query.document, type, (each) => this.identityOf(each)) : undefined;
    };
  }

  /** What a change can change of the project's queries (see `queriesByFile`): undefined, all of them. */
  protected invalidateQueries(region?: ReadonlySet<string>): void {
    if (!region || !this.queriesByFile) {
      this.queriesByFile = undefined;
      this.staleQueries.clear();
      return;
    }
    for (const [file, operations] of this.queriesByFile) {
      if (region.has(file) || operations.some((operation) => operation.dependencies.some((dependency) => region.has(dependency)))) this.staleQueries.add(file);
    }
  }

  /** Every query of the project, linked: what the rule after a mutation looks at. */
  protected projectQueries(): LinkedOperation[] {
    // Every query of the project, kept from earlier checks or linked now: whoever takes them owes every
    // file (a module that starts or stops reading a field changes them), until the readers of what a
    // mutation inserts are an answer of their own.
    entered(WHOLE_PROJECT);
    // The index's bookkeeping is what keeps these: without it (never built, or let go), every module is linked again.
    if (!this.queryFields.initialized) this.queriesByFile = undefined;
    this.queryFields.fieldsOf('', () => this.schemaModules(), (file) => this.analyze(file));
    const sources = this.schemaModules();
    const known = (this.queriesByFile ??= new Map());
    for (const file of sources) {
      if (known.has(file) && !this.staleQueries.has(file)) continue;
      const out: LinkedOperation[] = [];
      for (const operation of this.queriesIn(file)) this.addQuery(out, operation);
      known.set(file, out);
    }
    this.staleQueries.clear();
    if (known.size > sources.length) for (const file of [...known.keys()]) if (!sources.includes(file)) known.delete(file);
    return sources.flatMap((file) => known.get(file) ?? []);
  }

  /** A module's queries, to link (`addQuery`) for `projectQueries`: none while it has errors. */
  private queriesIn(file: string): OperationIR[] {
    const analysis = this.analyze(file);
    if (!analysis || analysis.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) return [];
    return analysis.operations.filter((operation) => operation.operation === 'query');
  }

  private addQuery(out: LinkedOperation[], operation: OperationIR): void {
    const linked = this.link(operation);
    if (!linked.derived && !linked.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) out.push(linked);
  }

  /**
   * `projectQueries` in steps: the modules the index of reads analyses (`sharedFieldsSteps`), then each query of the
   * project not linked since the last change, one a step. What a mutation whose result carries what every query reads
   * links before its own link, which then finds them all linked.
   */
  *projectQueriesSteps(): Steps<void> {
    yield* this.sharedFieldsSteps();
    yield;
    if (!this.queryFields.initialized) this.queriesByFile = undefined;
    this.queryFields.fieldsOf('', () => this.schemaModules(), (file) => this.analyze(file));
    const known = (this.queriesByFile ??= new Map());
    for (const file of this.schemaModules()) {
      if (known.has(file) && !this.staleQueries.has(file)) continue;
      const out: LinkedOperation[] = [];
      for (const operation of this.queriesIn(file)) {
        yield;
        this.addQuery(out, operation);
      }
      known.set(file, out);
      this.staleQueries.delete(file);
    }
  }

  /**
   * The queries whose author wrote a `stableUnder`, linked, and what the `startPages()` calls of a feed definition
   * declare, by its operation's name. Only the modules that have the word in their text are analyzed, and those of the
   * definitions they start: in a project without one, a mutation asks nothing of the other modules, so that a page's
   * output does not depend on every module of the project.
   */
  protected stableQueries(): { readonly queries: readonly LinkedOperation[]; readonly starts: ReadonlyMap<string, readonly (readonly string[])[]> } {
    const starts = new Map<string, (readonly string[])[]>();
    const queries = new Map<string, LinkedOperation>();
    const linked = (operation: OperationIR) => {
      const known = queries.get(operation.name);
      if (known) return known;
      const query = this.link(operation);
      if (!query.derived && !query.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) queries.set(operation.name, query);
      return query;
    };
    const sound = (file: string) => {
      const analysis = this.analyze(file);
      return analysis && !analysis.diagnostics.some((diagnostic) => diagnostic.severity === 'error') ? analysis : undefined;
    };
    const mentioning = new Set(this.callerIndex().filesWith('stableUnder'));
    for (const file of this.sourceFiles()) {
      if (!mentioning.has(file)) continue;
      const analysis = sound(file);
      if (!analysis) continue;
      for (const operation of analysis.operations) {
        if (operation.operation === 'query' && (operation.stableUnder || Array.isArray(analysis.stableUnderOf(operation)))) linked(operation);
      }
      for (const { file: home, definition, fields } of analysis.stableStarts) {
        const owner = sound(home);
        const operation = owner?.operations.find((each) => each.definition === definition && owner.isFeed(each));
        if (!operation) continue;
        const { name } = linked(operation);
        starts.set(name, [...(starts.get(name) ?? []), fields]);
      }
    }
    return { queries: [...queries.values()], starts };
  }

  /** Whether this operation's document consulted the project-wide field index, or the queries of the project. */
  readsSharedFields(operation: LinkedOperation): boolean {
    return this.sharedReads.has(operation) || this.carried.has(operation);
  }

  /**
   * Whether what this operation selects is answered by the index of reads by type, which a change leaves modules to
   * analyse in (`sharedFieldsStale`): a shared subscription's event, or a mutation's result that carries what every
   * query reads (`mutationResults: 'shared'`). Without it a mutation's result asks only the queries with a `stableUnder`.
   */
  readsFieldIndex(operation: LinkedOperation): boolean {
    return this.sharedReads.has(operation) || this.readsProjectQueries(operation);
  }

  /** Whether what this mutation's result carries is found from every query of the project, linked (`projectQueriesSteps`). */
  readsProjectQueries(operation: LinkedOperation): boolean {
    return this.carried.has(operation) && this.config.mutationResults === 'shared';
  }

  /** Whether another module changed the fields this operation selects for the cache. */
  sharedReadsChanged(operation: LinkedOperation): boolean {
    const carried = this.carried.get(operation);
    if (carried) {
      return !sameCarried(this.carriedBy(carried.first, carried.entities), carried.fields);
    }
    const reads = this.sharedReads.get(operation);
    if (!reads) return false;
    for (const [type, before] of reads) {
      // `Type()`: every field read on it, with arguments too (an optimistic value written whole).
      const now = type.endsWith('()') ? this.readsOn(type.slice(0, -2)) : this.sharedFields(type);
      if (before !== now && (before.length !== now.length || before.some((name, i) => name !== now[i]))) return true;
    }
    return false;
  }

  /**
   * The modules whose part of the project's queries a change of these files can change, in the program held now;
   * undefined for all of them. Taken before an update and after it: a caller may stop reading one module and start
   * reading another.
   */
  protected contributionRegion(files: readonly string[]): ReadonlySet<string> | undefined {
    if (!this.queryFields.initialized || this.projectWideLookup || !files.length) return undefined;
    const region = this.callerIndex().selectionRegion(files, this.config.output, this.callerNames, this.watchesImporters);
    if (!region) return undefined;
    const members = [...this.searchedMembers];
    // A member called by type can acquire its first implementation in an unrelated
    // module. Test the old and new region for the names actually queried, misses included.
    for (const file of region) {
      const analysis = members.length ? this.analysisOf(file) : undefined;
      if (analysis && members.some((name) => analysis.membersNamed(name).length)) return undefined;
    }
    return region;
  }

  /** The project's queries of a region (see `contributionRegion`) are taken again when next asked for; all of them for undefined. */
  protected invalidateFieldContributions(region: ReadonlySet<string> | undefined): void {
    if (!this.queryFields.initialized) return;
    if (region) this.queryFields.invalidate(region);
    else this.queryFields.invalidate();
    this.invalidateQueries(region);
  }

  /**
   * Where the project's queries and fragments select a field of this name. The index of reads tells which modules do:
   * only those are analysed for it.
   */
  protected readsOf(name: string): readonly ListRead[] {
    return this.listReads.get(name, () => {
      const out: ListRead[] = [];
      const walk = (set: SelectionSet, root: RootIR, path: readonly string[]) => {
        for (const field of set.fields.values()) {
          const at = [...path, field.key];
          if (field.name === name) out.push({ owner: set, field, root, path: at });
          if (field.set) walk(field.set, root, at);
        }
        for (const inline of set.inline.values()) walk(inline, root, path);
      };
      entered(readersOf(name));
      const reading = new Set(indexReads(() => this.queryFields.modulesReading(name, () => this.schemaModules(), (file) => this.analyze(file))));
      for (const file of this.schemaModules()) {
        const analysis = reading.has(file) ? this.analyze(file) : undefined;
        if (!analysis) continue;
        for (const fragment of analysis.fragments.values()) walk(fragment.set, fragment, []);
        for (const operation of analysis.operations) if (operation.operation === 'query') walk(operation.set, operation, []);
      }
      return out;
    });
  }

  /**
   * An insert shows its value in the list `insert.into` names at once, so the value has to have
   * every field that list's items read (in any query or fragment of the project that selects
   * the list, under the same response key, or in the feed's pages operation): each field left
   * out is TACTIQL1129 at the object that lacks it, naming the reader. A list the compiler finds
   * no read of is not checked (the runtime says in development that no list showed it).
   * Returns the diagnostics and the modules of the readers, which the mutation's module now
   * depends on.
   */
  /**
   * Where a definition's result lands in its module's operations: the field whose selection
   * spreads the consumer fragment (`file#name`), its response key and the type it is a field of.
   */
  protected definitionListField(file: string, spread: string): { field: string; key: string; parent: string } | undefined {
    const search = (set: SelectionSet): { field: string; key: string; parent: string } | undefined => {
      for (const field of set.fields.values()) {
        if (!field.set) continue;
        if (field.set.spreads.has(spread) || [...field.set.inline.values()].some((inline) => inline.spreads.has(spread))) {
          return { field: field.name, key: field.key, parent: set.type };
        }
        const deeper = search(field.set);
        if (deeper) return deeper;
      }
      for (const inline of set.inline.values()) {
        const deeper = search(inline);
        if (deeper) return deeper;
      }
      return undefined;
    };
    for (const operation of this.analyze(file)?.operations ?? []) {
      const found = search(operation.set);
      if (found) return found;
    }
    return undefined;
  }

  /** Whether a selection on `condition` (a type, or an inline fragment's) holds for objects of `type`. */
  protected applies(condition: string, type: string): boolean {
    return condition === type || this.schema.possibleTypes(condition).includes(type);
  }

  /** What these selections select on objects of `type`, by response key: fragments spread in them and inline fragments for it included. */
  protected sourceItemFields(sources: readonly Source[], type: string): Map<string, { name: string; args: number; nested: Source[]; readers: Source[] }> {
    const out = new Map<string, { name: string; args: number; nested: Source[]; readers: Source[] }>();
    const visit = (set: SelectionSet, root: RootIR, path: readonly string[], seen: ReadonlySet<string>) => {
      if (!this.applies(set.type, type)) return;
      for (const field of set.fields.values()) {
        let entry = out.get(field.key);
        if (!entry) out.set(field.key, (entry = { name: field.name, args: field.args.length, nested: [], readers: [] }));
        const at = [...path, field.key];
        entry.readers.push({ set, root, path: at });
        if (field.set) entry.nested.push({ set: field.set, root, path: at });
      }
      for (const inline of set.inline.values()) visit(inline, root, path, seen);
      for (const spread of set.spreads.values()) {
        const fragment = this.analyze(spread.file)?.fragments.get(spread.name);
        if (!fragment || seen.has(fragment.name)) continue;
        visit(fragment.set, fragment, [], new Set([...seen, fragment.name]));
      }
    };
    for (const source of sources) visit(source.set, source.root, source.path, new Set(source.root.kind === 'fragment' ? [source.root.name] : []));
    return out;
  }
}
