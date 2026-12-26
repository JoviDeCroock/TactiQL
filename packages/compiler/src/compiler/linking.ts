/**
 * Linking the operations of a module (`link`), and the artifact of each.
 */
import { createHash } from 'node:crypto';
import { relative } from 'node:path';
import { getNamedType, getNullableType, isListType, isObjectType, Kind, parse, type GraphQLOutputType } from 'graphql';
import '../analysis/analysis-frames.ts';
import { laterRefusal } from '../analysis/analyze-messages.ts';
import { emptyPartsOf, labelsTwice, operationParts, partRetry, type EmptyPart, type PartRetryWay } from '../link/later.ts';
import { codes, type Code, type Diagnostic, type ExtraArgs } from '../diagnostics/diagnostics.ts';
import { lazyLoads } from '../link/lazy-code.ts';
import { pageLists } from '../link/lists.ts';
import { nullableShapes } from '../analysis/nullable-shapes.ts';
import { abstractResultTypes, carriedTypes, compactPlaces, selectionsOn, insertedAt, mutationResultTypes, namedResultTypes, pagedArguments, queryPlaces } from '../link/query-places.ts';
import { insertTargets, removeTargets } from '../link/list-asks.ts';
import { rootList } from '../link/refetch-rule.ts';
import { guardVariables, skipInfo } from '../link/skip.ts';
import { type InsertCheck, type OperationIR, type SelectionSet } from '../ir.ts';
import { shorterQuery } from '../link/optimize-query.ts';
import { type LinkResult } from '../link/link.ts';
import { asSent } from '../link/link-functions.ts';
import { testReadProblems } from '../project/test-reads.ts';
import { guardInfo, verifyInfo } from '../link/verify.ts';
import { within } from '../checker/text-reads.ts';
import { listFieldsOf, type LinkedOperation, newUses, frameOf, mergeEntities, laterDefersNothing } from './compiler-types.ts';
import type { ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import { SiteKeys } from './site-keys.ts';

export abstract class Linking extends SiteKeys {
  /** @internal An operation's link if one was made (`link`), without making it: what an editor may answer from. */
  heldLink(operation: OperationIR): LinkedOperation | undefined {
    return this.links.get(operation.sharedWith ?? operation);
  }

  /** Resolves the fragments an operation spreads, across modules, into one document. */
  link(operation: OperationIR): LinkedOperation {
    // A subscription call that shares an earlier call's operation is sent as that one.
    if (operation.sharedWith) return this.link(operation.sharedWith);
    // Under the frame of its module's links: what linking reads of other files is recorded in `linkUses`.
    const file = this.analysisOf(operation.file)?.file ?? operation.file;
    this.linkDepth++;
    try {
      return within(frameOf(this.usesOf(file), `link:${file}`, file), () => this.linkOnce(operation));
    } finally {
      this.linkDepth--;
    }
  }

  private linkOnce(operation: OperationIR): LinkedOperation {
    const cached = this.links.get(operation);
    if (cached) return cached;
    if (operation.derived) return this.derivedLink(operation);

    const owner = this.analysisOf(operation.file)!;
    const linking = this.linking;
    const { result, empty, deferred, carried, test, events, insertedInto } = this.linkedDocument(operation, owner);
    // A read the analysis rejected (an argument it could not move to the query start, a
    // field called without its arguments) leaves the document incomplete: validating it
    // only repeats that error as a compiler bug. The error at the read is the one to fix.
    const rejected = [operation.file, ...result.fragments.map((fragment) => fragment.file)]
      .some((file) => this.analyze(file)?.diagnostics.some((diagnostic) => diagnostic.severity === 'error'));
    // Two parts with one label (`<Later>`): said below at each site, not as a document the compiler got wrong.
    const sameLabel = (problem: { code: string; message: string }) => problem.code === codes.invalidDocument && /"defer\(label:\)".*must be unique/.test(problem.message);
    const problems = (rejected ? result.problems.filter((problem) => problem.code !== codes.invalidDocument) : result.problems).filter((problem) => !sameLabel(problem));
    const diagnostics = problems.map((problem) => {
      if ((problem.code === codes.invalidDocument || problem.code === codes.incompleteImplementation) && !problem.at && problem.origins) {
        const traced = this.traceInvalid(operation, result, problem);
        if (traced) return traced;
      }
      const at = problem.at;
      const analysis = at ? this.analysisOf(at.file) : undefined;
      // The site's own advice replaces the recipe's text; the recipe it names stays.
      const extra = [{ help: problem.help, recipe: problem.recipe, fix: problem.fix }] as ExtraArgs<Code>;
      const diagnostic = analysis && at
        ? analysis.diagnostic('error', problem.code, at.start, at.end, problem.message, ...extra)
        : owner.diagnostic('error', problem.code, operation.start, operation.end, problem.message, ...extra);
      if (problem.related) diagnostic.related = problem.related.map((related) => this.locate(related.file, related.start, related.end, related.message));
      return diagnostic;
    });
    // `<Later>` (see later.ts): where step 1 builds no part, and parts that bring nothing.
    let parts = result.problems.every(sameLabel) && result.document.includes('@defer') ? operationParts(this.schema.schema, result.document) : [];
    let retries: PartRetryWay[] = [];
    if (parts.length) ({ parts, retries } = this.laterParts(operation, result, parts, diagnostics));
    // A `<Later>` all of whose sites the first part has: it defers nothing (one with a site that brings
    // something does defer, and its other sites are simply in the first part).
    if (empty.length) this.emptyLaterParts(operation, result, empty, deferred, diagnostics);
    // What tests read of an app operation's data: only what its document has (see test-reads.ts).
    if (!test && this.config.tests.length && !result.problems.length) {
      this.linking = owner.file;
      try {
        diagnostics.push(...testReadProblems(this.testReadsHost(), operation, result.document));
      } finally {
        this.linking = linking;
      }
    }
    const { inserted, replaced, counted } = this.insertChecks(operation, owner, result, events, insertedInto, diagnostics);
    // The feeds of `remove: { from: feed }`: where the compiler follows each.
    const removedFrom = operation.removeFeeds?.map((origin) => this.feedNames(origin));

    // The manifest's text and the id's hash are of the bytes urql sends, so a server that checks
    // a text against its id (automatic persisted queries) accepts what arrives.
    // The test fragments that read something of this operation's data, which it leaves out.
    const reads = (set: SelectionSet) => set.fields.size > 0 || set.spreads.size > 0 || set.inline.size > 0;
    const leftOut = result.leftOut
      .filter((fragment) => reads(this.standIns.get(fragment)?.set ?? fragment.set))
      .map((fragment) => ({ name: fragment.name, file: fragment.file }));
    const shorter = this.config.optimizeQueries && operation.operation === 'query' && !rejected &&
      !result.problems.length && result.native === undefined && !deferred.size
      ? shorterQuery(this.schema.schema, result.named?.document ?? result.document) : undefined;
    const sent = shorter ?? asSent(result.named?.document ?? result.document);
    const persistedDocument = result.named?.native ?? result.native ?? sent;
    const entities = mergeEntities(result.entities, operation.entities);
    // Where the result holds the object each insert is confirmed by: null there, it inserted nothing.
    const insertedPlaces = operation.operation === 'mutation' && operation.inserts?.length && !result.problems.length
      ? insertedAt(this.schema, result.document, [...new Set(operation.inserts.map((check) => check.type))], (type) => this.identityOf(type))
      : undefined;
    // The one query whose data a list removed from is read from where the call names it (none for a
    // fragment's props, a nested feed's later pages, or data of two queries): `tactiql print` says it is asked.
    const heldBy = (check: InsertCheck) => {
      const sources = check.held?.() ?? [];
      const names = new Set(sources.map((source) => source.root.kind === 'operation' && source.root.operation === 'query' && !source.root.derived ? source.root.name : ''));
      return names.size === 1 && !names.has('') ? [...names][0] : undefined;
    };
    const loads = result.lazy.length && !result.problems.length
      ? lazyLoads(operation.file, result.lazy, (root, start, end) => this.analysisOf(root.file)?.rendersAt(root, start, end)) : [];
    const linked: LinkedOperation = {
      name: operation.name,
      kind: operation.operation,
      file: operation.file,
      document: result.document,
      ...(shorter ? { optimized: true as const } : {}),
      ...(result.named ? { names: result.named.names } : {}),
      sent,
      persistedDocument,
      id: createHash('sha256').update(persistedDocument).digest('hex'),
      variables: result.variables,
      ...(result.directiveVariables ? { directiveVariables: result.directiveVariables } : {}),
      // With the modules whose fragment was left out because they reported an error: `check` of this module names that error.
      dependencies: [...new Set([...result.fragments.map((fragment) => fragment.file), ...(inserted?.readers ?? []), ...(removedFrom?.flatMap((each) => each.files) ?? []), ...result.failedModules])].filter((file) => file !== operation.file),
      fragments: result.fragments.map((fragment) =>
        result.merged.includes(fragment.name)
          ? { name: fragment.name, file: fragment.file, merged: true as const, into: result.mergedInto.get(fragment.name) ?? [] }
          : { name: fragment.name, file: fragment.file }),
      typenames: result.typenames,
      places: operation.operation === 'query' && !result.problems.length
        ? queryPlaces(this.schema, result.document, (type) => this.identityOf(type), this.config.refetch)
        : undefined,
      skip: operation.operation === 'query' && !result.problems.length ? skipInfo(result.document, this.schema.queryType!) : undefined,
      guards: !result.problems.length ? guardVariables(result.document) : [],
      ...(loads.length ? { loads } : {}),
      ...(parts.length ? { parts } : {}),
      ...(retries.length ? { retries } : {}),
      entities,
      directResultTypes: operation.operation === 'mutation' && entities && !result.problems.length
        ? mutationResultTypes(this.schema, result.document, entities)
        : undefined,
      namedResultTypes: operation.operation === 'mutation' && entities && !result.problems.length
        ? namedResultTypes(this.schema, result.document, entities)
        : undefined,
      abstractResultTypes: operation.operation === 'mutation' && entities && !result.problems.length
        ? abstractResultTypes(this.schema, result.document, entities)
        : undefined,
      ...(operation.patchWrites ? { patch: operation.patchWrites } : {}),
      ...(operation.refetch ? { refetch: operation.refetch } : {}),
      ...(operation.insertCall ? { inserts: true } : {}),
      ...(operation.inserts?.length
        ? {
          insertsInto: insertTargets(operation.inserts, this.schema.queryType ?? 'Query', (check) => check.feed && this.feedNames(check.feed).names,
            operation.refetch?.kind === 'false' ? replaced : undefined, (check) => check.feed && (replaced(check) ? this.pagesByCursor(check.feed) : false), insertedPlaces, counted),
        }
        : {}),
      ...(insertedPlaces && Object.keys(insertedPlaces).length ? { inserted: insertedPlaces } : {}),
      ...(operation.removeCall ? { removes: operation.removeCall } : {}),
      ...(operation.removeFromFeed ? { removesFromFeed: operation.removeFromFeed } : {}),
      // Each feed it removes from, followed to its startPages(): `tactiql print` asks those alone.
      ...(removedFrom?.length && removedFrom.every((each) => each.names) ? { removesFromFeeds: [...new Set(removedFrom.flatMap((each) => each.names!))].sort() } : {}),
      // Each list read from query data it removes from (`remove: { from: issue.labels({ first: 10 }) }`): `tactiql print` asks the queries that hold it.
      ...(operation.removeLists?.length ? { removesFromLists: removeTargets(operation.removeLists, this.schema.queryType ?? 'Query', counted, heldBy) } : {}),
      // A subscription: what its event cannot bring of what queries read (`tactiql print` says it, with the way out).
      ...(result.unbrought?.length ? { unbrought: result.unbrought } : {}),
      // The lists asked again whatever refetch says: a page reads their count or cursors (TACTIQL1363).
      ...(() => {
        const asks = { ...(operation.inserts?.some((check) => counted(check)) ? { insert: true as const } : {}), ...(operation.removeLists?.some((check) => counted(check)) ? { remove: true as const } : {}) };
        return Object.keys(asks).length ? { counted: asks } : {};
      })(),
      annotated: result.annotated,
      feed: operation.feed && { type: operation.feed.type, via: operation.feed.via, parent: operation.feed.parent, path: operation.route?.path },
      pagedBy: operation.operation === 'query' && !result.problems.length && owner.isFeed(operation)
        ? pagedArguments(result.document, pageLists(this.schema, result.document, (type) => this.identityOf(type)))
        : undefined,
      ...(operation.operation === 'query' && owner.isPreviousFeed(operation) ? { direction: 'previous' as const } : {}),
      ...(() => {
        // A query's own, as its definition writes it, with the arguments down to its lists.
        if (operation.operation === 'query' && operation.stableUnder && !owner.isFeed(operation) && !result.problems.length) {
          return { stableUnder: operation.stableUnder.fields, listedBy: pagedArguments(result.document, pageLists(this.schema, result.document, (type) => this.identityOf(type))) };
        }
        const stable = operation.operation === 'query' && owner.isPages(operation) ? owner.stableUnderOf(operation) : undefined;
        return stable === undefined || stable === 'unknown' ? {} : { stableUnder: stable };
      })(),
      ...(test ? { test: true as const } : {}),
      ...(leftOut.length ? { leftOut } : {}),
      diagnostics,
    };
    if (carried) this.carried.set(linked, carried);
    else if (result.sharedReads?.size) this.sharedReads.set(linked, result.sharedReads);
    this.links.set(operation, linked);
    if (result.routes.length) {
      linked.routes = result.routes.map((route) => ({ feed: route.feed.name, path: route.path, pages: this.link(route.pages), operation: route.pages, bind: route.bind }));
      for (const route of linked.routes) diagnostics.push(...route.pages.diagnostics);
    }
    this.linkBindings.set(linked, { bindings: result.bindings, specialized: result.specialized });
    // What a guard the query cannot keep covers (TACTIQL1342) is made when asked (`notes`), from the linked document.
    if (!rejected && !result.problems.length) this.noted.set(linked, operation);
    return linked;
  }

  /** (An operation never sent: see `linkOnce`.) */
  private derivedLink(operation: OperationIR): LinkedOperation {
    // Never sent: each parent's route has a pages operation of its own.
    const stub: LinkedOperation = {
      name: operation.name, kind: operation.operation, file: operation.file, document: '', sent: '', persistedDocument: '', id: '',
      variables: operation.variables, dependencies: [], fragments: [], typenames: [], guards: [], derived: true, diagnostics: [],
      feed: operation.feed && { type: operation.feed.type, via: operation.feed.via, parent: operation.feed.parent },
    };
    this.links.set(operation, stub);
    return stub;
  }

  /** (The document of an operation, linked under the frame of its module: see `linkOnce`.) */
  private linkedDocument(operation: OperationIR, owner: ModuleAnalysis) {
    const linking = this.linking;
    this.linking = owner.file;
    let result: LinkResult;
    // An operation only tests start is linked with every fragment; one of the app without
    // those of modules only tests import. Its module's importers say which.
    if (this.isTest(operation.file)) this.usesOf(owner.file).importers.add(operation.file);
    const test = this.testOnly(operation.file);
    // `<Later>` parts the first part already has every field of (see later.ts): spread without `@defer`.
    let empty: EmptyPart[] = [];
    let deferred: ReadonlySet<string> = new Set();
    let carried: typeof this.lastCarried;
    // A subscription whose events go into a list selects what the list's items read (see `eventSelection`).
    const events = operation.operation === 'subscription' && operation.inserts?.some((check) => check.event) ? this.eventSelection(operation, owner) : undefined;
    // A mutation whose insert puts a value in a list selects what the list's items read of the object that replaces it (see `insertedSelection`).
    const insertedInto = operation.operation === 'mutation' && operation.inserts?.length ? this.insertedSelection(operation) : undefined;
    try {
      const linker = test ? this.linker : this.appLinker;
      result = this.linkCarrying(operation, (carrying) => {
        this.carrying = carrying;
        try {
          return linker.link(events?.operation ?? insertedInto?.operation ?? operation, this.config.fragmentArguments);
        } finally {
          this.carrying = undefined;
        }
      });
      carried = this.lastCarried;
      if (operation.operation === 'query' && result.document.includes('@defer') && !result.problems.length) {
        empty = emptyPartsOf(result.document, this.schema.schema, (type) => this.identityOf(type), this.askedKeys(result.fragments.map((fragment) => fragment.file)));
        deferred = new Set(operationParts(this.schema.schema, result.document).map((part) => part.label));
        if (empty.length) result = linker.link(operation, this.config.fragmentArguments, new Set(empty.map((part) => part.label)));
      }
      // What the document holds of other modules: their fragments, as their analyses say.
      for (const fragment of result.fragments) this.linkUsesOf()!.analyses.add(fragment.file);
      // And those whose fragment was left out for an error: fixing it puts the fragment back.
      for (const file of result.failedModules) this.linkUsesOf()!.analyses.add(file);
    } finally {
      this.linking = linking;
    }
    return { result, empty, deferred, carried, test, events, insertedInto };
  }

  /** (How each `<Later>` part is asked again, and the parts that cannot be: see `linkOnce`.) */
  private laterParts(operation: OperationIR, result: LinkResult, parts: ReturnType<typeof operationParts>, diagnostics: Diagnostic[]): { parts: ReturnType<typeof operationParts>; retries: PartRetryWay[] } {
    let retries: PartRetryWay[] = [];
    const files = [operation.file, ...result.fragments.map((fragment) => fragment.file)];
    const siteOf = (label: string) => {
      for (const file of new Set(files)) {
        const analysis = this.analysisOf(file);
        const site = analysis?.laterSites.find((candidate) => candidate.label === label);
        if (analysis && site) return { analysis, site };
      }
      return undefined;
    };
    // A mutation's or a subscription's result comes whole: no part of it can show earlier.
    if (operation.operation !== 'query') {
      for (const part of parts) {
        const found = siteOf(part.label);
        if (!found) continue;
        const name = found.analysis.sourceText.slice(found.site.element.start + 1).match(/^[\w$.]+/)?.[0] ?? 'it';
        diagnostics.push(found.analysis.diagnostic('error', codes.laterNotBuilt, found.site.element.start, found.site.element.end,
          laterRefusal(operation.operation, name, operation.name), { recipe: 'outside-later' }));
      }
      parts = [];
    } else {
      // One label on two parts (two modules of one name, as for fragments): the response cannot tell them apart.
      const twice = labelsTwice(result.document);
      const seen = new Set<string>();
      for (const part of parts) {
        if (twice.has(part.label) && seen.has(part.label)) {
          const sites = [...new Set(files)].flatMap((file) => {
            const analysis = this.analysisOf(file);
            return (analysis?.laterSites ?? []).filter((site) => site.label === part.label).map((site) => ({ analysis: analysis!, site }));
          });
          for (const [index, { analysis, site }] of sites.entries()) {
            const others = sites.filter((_, other) => other !== index).map((other) => relative(this.config.root, other.site.file));
            diagnostics.push(analysis.diagnostic('error', codes.duplicateName, site.element.start, site.element.end,
              `The part "${part.label}" of ${operation.name} is also deferred by ${[...new Set(others)].join(', ')}: a response's parts are told apart by their labels. ` +
              'The label is the function and component inside <Later>, after the module as fragment names have it: rename one of the functions or modules.', { recipe: 'rename' }));
          }
        }
        seen.add(part.label);
      }
      // How a `<Later>`'s retry asks each part: alone, by its object's key, or the whole query (see later.ts).
      retries = parts.map((part) => {
        const way = partRetry(this.schema, result.document, part, (type) => this.identityOf(type), (type) => this.config.refetch[type]);
        return 'retry' in way ? { label: part.label, retry: way.retry } : { label: part.label, whole: way.whole };
      });
    }
    return { parts, retries };
  }

  /** (A `<Later>` that defers nothing: see `linkOnce`.) */
  private emptyLaterParts(operation: OperationIR, result: LinkResult, empty: EmptyPart[], deferred: ReadonlySet<string>, diagnostics: Diagnostic[]): void {
    const files = [operation.file, ...result.fragments.map((fragment) => fragment.file)];
    const sitesOf = (label: string) => {
      for (const file of new Set(files)) {
        const analysis = this.analysisOf(file);
        const site = analysis?.laterSites.find((candidate) => candidate.label === label);
        if (analysis && site) return { analysis, site };
      }
      return undefined;
    };
    const emptyLabels = new Set(empty.map((part) => part.label));
    for (const part of empty) {
      const found = sitesOf(part.label);
      if (!found) continue;
      const { analysis, site } = found;
      const others = analysis.laterSites.filter((other) => other.later.start === site.later.start && deferred.has(other.label));
      if (!others.every((other) => emptyLabels.has(other.label))) continue;
      diagnostics.push(analysis.diagnostic('warning', codes.laterDefersNothing, site.element.start, site.element.end,
        laterDefersNothing(operation.name, site.fragment, part), { recipe: 'component-inside' }));
    }
  }

  /** (What the inserts, removes and events of an operation are checked for: see `linkOnce`.) */
  private insertChecks(operation: OperationIR, owner: ModuleAnalysis, result: LinkResult, events: ReturnType<Linking['eventSelection']> | undefined,
    insertedInto: ReturnType<Linking['insertedSelection']> | undefined, diagnostics: Diagnostic[]) {
    // What the inserts of a mutation write, against what their lists' items read.
    const inserted = operation.inserts || operation.removeLists || operation.values ? this.insertDiagnostics(operation) : undefined;
    if (inserted) diagnostics.push(...inserted.diagnostics);
    if (events) diagnostics.push(...events.diagnostics);
    // An insert whose list is not asked again (`refetch: false`, the end of a `{ previous }` feed) needs an object in the result
    // to take the row's place, with every field the value writes: without, the list is asked anyway (as the runtime does, `carries`).
    const appended = (check: InsertCheck) => !!check.feed && !!check.previous && check.place === 'end';
    const carriedByResult = operation.operation === 'mutation' && operation.inserts?.some((check) => operation.refetch?.kind === 'false' || appended(check)) && !result.problems.length
      ? carriedTypes(this.schema, result.document, mergeEntities(result.entities, operation.entities) ?? {})
      : undefined;
    const carries = (type: string) => carriedByResult === undefined || carriedByResult.some((each) => each === type || this.schema.possibleTypes(type).includes(each));
    /**
     * The fields the value writes that no result carries (a field with arguments, which it selects under no key the value has,
     * unless the list reads it without them: `comments()`), and those the list reads below them (`author.avatar`, see `insertedSelection`).
     */
    const uncarried = (check: InsertCheck) => [...new Set([
      ...check.values.flatMap((value) => [...value.fields.keys()].filter((name) => !!this.schema.field(value.type, name)?.args.length && !insertedInto?.carried.get(check)?.has(name))),
      ...insertedInto?.unselected.get(check) ?? [],
    ])].sort();
    /**
     * The fields of the mutation's payload with an object of the insert's type, where it returns none itself and has more
     * than one (`both { before after }`): the run time cannot tell which takes the row's place.
     */
    const choices = (check: InsertCheck): string[] => {
      const root = [...operation.set.fields.values()][0];
      const returned = root && this.schema.mutationType ? this.schema.field(this.schema.mutationType, root.name) : undefined;
      if (!returned || isListType(getNullableType(returned.type))) return [];
      const named = getNamedType(returned.type);
      const fits = (type: string) => this.applies(type, check.type) || this.applies(check.type, type);
      if (fits(named.name) || !isObjectType(named)) return [];
      const children = Object.values(named.getFields()).filter((child) => !child.args.length && !isListType(getNullableType(child.type)) && fits(getNamedType(child.type).name));
      return children.length > 1 ? children.map((child) => child.name) : [];
    };
    /** Whether the row is the server's once the mutation succeeds: query data as the value, or an object in the result with all it writes. */
    const replaced = (check: InsertCheck) => !!check.existing || (carries(check.type) && !uncarried(check).length && !choices(check).length);
    if (carriedByResult && operation.refetch?.kind === 'false') {
      const analysis = this.analysisOf(operation.file);
      const definition = parse(result.document).definitions.find((each) => each.kind === Kind.OPERATION_DEFINITION);
      const first = definition?.selectionSet.selections.find((each) => each.kind === Kind.FIELD);
      const field = first?.kind === Kind.FIELD ? first.name.value : undefined;
      for (const check of operation.inserts ?? []) {
        // An object the server has already (query data as the value) needs none in the result.
        if (check.existing || !check.at || !analysis || appended(check)) continue;
        const two = choices(check);
        if (two.length) {
          diagnostics.push(analysis.diagnostic('warning', codes.insertAskedAnyway, check.at.start, check.at.end,
            `${check.where} inserts into ${check.into} with refetch: false, but ${field ?? 'the mutation'} returns ${two.length} objects of ${check.type} ` +
            `(${two.join(', ')}), and which takes the row's place cannot be told: the row would stay as the value wrote it, so the list is asked again ` +
            `once the mutation succeeds, whatever refetch says. Return the new ${check.type} in one field, or leave refetch: false out.`,
            { recipe: 'leave-refetch' }));
          continue;
        }
        const missing = carries(check.type) ? uncarried(check) : [];
        if (missing.length) {
          diagnostics.push(analysis.diagnostic('warning', codes.insertAskedAnyway, check.at.start, check.at.end,
            `${check.where} inserts into ${check.into} with refetch: false, but the value writes ${missing.map((name) => `${check.type}.${name}`).join(', ')}, ` +
            `which takes arguments: ${field ?? 'the mutation'} cannot return it for the row, which would keep the value's, so the list is asked again once ` +
            `the mutation succeeds, whatever refetch says. Leave refetch: false out, or leave ${missing.join(', ')} out of the value (the row shows ` +
            'the server\'s once the list is next asked).',
            { recipe: 'leave-refetch' }));
          continue;
        }
        if (carries(check.type)) continue;
        const returns = field && this.schema.mutationType ? this.schema.field(this.schema.mutationType, field)?.type : undefined;
        // A mutation that returns an object of the type, or a payload with one (a field of it that is no list).
        const returnsType = (type: GraphQLOutputType) => {
          if (isListType(getNullableType(type))) return false;
          const named = getNamedType(type);
          if (named.name === check.type) return true;
          return isObjectType(named) && Object.values(named.getFields()).some((child) => !isListType(getNullableType(child.type)) && getNamedType(child.type).name === check.type);
        };
        const other = Object.values(this.schema.schema.getMutationType()?.getFields() ?? {}).find((each) => returnsType(each.type));
        diagnostics.push(analysis.diagnostic('warning', codes.insertAskedAnyway, check.at.start, check.at.end,
          `${check.where} inserts into ${check.into} with refetch: false, but ${field ?? 'the mutation'} returns ${returns ? String(returns) : 'nothing'}, ` +
          `no ${check.type} to take the row's place: the row would stay as the value wrote it, so the list is asked again once the mutation succeeds, ` +
          `whatever refetch says. ` +
          (other ? `Call a mutation that returns the new ${check.type} (${other.name}), or leave refetch: false out.` : 'Leave refetch: false out, or return the new object from the mutation.'),
          { recipe: other ? 'return-object' : 'leave-refetch' }));
      }
    }
    // A connection whose count or cursors a page reads beside the rows: the row changes them, and the client cannot
    // write them, so its list is asked again whatever refetch says (as the runtime does, `OperationArtifact.counted`).
    const counted = (check: InsertCheck) => {
      // An event's row asks nothing, whatever a page reads: the count stays the server's until the list is next asked.
      if (operation.operation === 'subscription') return undefined;
      const read = inserted?.counted.get(check);
      return read && `${read.reader} reads ${read.what}, which the ${check.removes ? 'removed' : 'inserted'} row changes and the client cannot write`;
    };
    if (operation.refetch?.kind === 'false' && inserted?.counted.size && !result.problems.length) {
      const analysis = this.analysisOf(operation.file);
      for (const [check, read] of inserted.counted) {
        if (!check.at || !analysis) continue;
        const what = read.what.split('.')[1]!;
        diagnostics.push(analysis.diagnostic('warning', codes.insertCounted, check.at.start, check.at.end,
          `${check.where} ${check.removes ? `removes ${check.removes.join(', ') || 'an object'} from` : 'inserts into'} ${check.into} with refetch: false, but ` +
          `${read.reader} reads ${read.what} beside its rows, which the ${check.removes ? 'removed' : 'inserted'} row changes and the client cannot write ` +
          (what === 'cursor' ? '(an inserted edge has its neighbour\'s cursor until the server answers)' : read.given ? `(an inserted edge has the ${what} insert.edge gives until the server answers)` : `(it shows the server's ${what} until the server answers)`) +
          ': the list is asked again once the mutation succeeds, whatever refetch says. Leave refetch: false out (it asks the same), ' +
          `or read ${what} where no list ${check.removes ? 'a remove takes from' : 'an insert goes into'} shows it.`,
          { recipe: 'leave-refetch' }));
      }
    }
    if (operation.operation === 'query' && operation.stableUnder && !result.problems.length) this.checkStableUnder(operation, result.document, diagnostics);
    // A subscription's events change a list whose count or cursors a page reads beside the rows: an event asks nothing, so
    // the page shows the count from before them, unless its refetch asks the page's query on each event (TACTIQL1364).
    if (operation.operation === 'subscription' && inserted?.counted.size && !result.problems.length) {
      const refetch = operation.eventRefetch;
      const analysis = this.analysisOf(operation.file);
      for (const [check, read] of inserted.counted) {
        if (!check.at || !analysis) continue;
        // `refetch: ['Label']` naming the rows' type or the object that holds the list asks the queries that hold it, on each event.
        if (refetch?.kind === 'unknown' || (refetch?.kind === 'types' && [check.type, ...check.parents, ...(check.removes ?? [])].some((type) => refetch.types.includes(type)))) continue;
        const what = read.what.split('.')[1]!;
        const verb = check.removes ? 'takes each event\'s object out of' : 'puts each event\'s object into';
        diagnostics.push(analysis.diagnostic('warning', codes.eventCounted, check.at.start, check.at.end,
          `${check.where} ${verb} ${check.into}, but ${read.reader} reads ${read.what} beside its rows, which each event changes and the client ` +
          'cannot write: an event asks nothing again, so the page shows ' +
          (what === 'cursor' ? 'the neighbour\'s cursor for an inserted edge' : `the ${what} from before the events`) +
          ' until the list is next asked (a refetch, a poll, new variables). ' +
          `Refetch the list on each event (refetch: ['${check.type}']), or read ${what} where no list the events change shows it.`,
          { recipe: 'refetch-each-event' }));
      }
    }
    // The lists' readers it compared with were found among every query of the project: any
    // change can change them (see `dependencyOf`).
    if (operation.inserts?.length || operation.removeLists?.length || operation.values?.length) {
      let uses = this.linkUses.get(owner.file);
      if (!uses) this.linkUses.set(owner.file, (uses = newUses()));
      uses.anything = true;
      for (const reader of inserted?.readers ?? []) uses.analyses.add(reader);
    }
    return { inserted, replaced, counted };
  }

  /**
   * A query's `stableUnder` against its lists (TACTIQL1373): each field it names is one of the
   * items of a list of objects with key fields the query has, of their type or one it can be
   * (an error otherwise, a typo would read as stable); one the list does not select is a
   * warning, as the list then shows nothing of it. A query with no such list has nothing to leave alone.
   */
  private checkStableUnder(operation: OperationIR, document: string, diagnostics: Diagnostic[]): void {
    const analysis = this.analysisOf(operation.file);
    const declared = operation.stableUnder;
    if (!analysis || !declared) return;
    const places = queryPlaces(this.schema, document, (type) => this.identityOf(type), this.config.refetch);
    const items = [...places.open.keys()].filter((type) => rootList(places, type)).sort();
    const at = (message: string, recipe: 'field-of-type' | 'leave-out' | 'selected-field', severity: 'error' | 'warning' = 'error') =>
      diagnostics.push(analysis.diagnostic(severity, codes.stableUnderUnread, declared.start, declared.end, message, { recipe }));
    if (!items.length) {
      at(`${operation.name} declares stableUnder, and has no list it can leave alone: a list of objects with key fields at the query's root, ` +
        'one with arguments, or one under an object without key fields. After a mutation it is asked as the rule says for what it holds, ' +
        'and stableUnder changes nothing: leave it out, or declare it on the query that shows the list.', 'leave-out');
      return;
    }
    const types = (type: string) => (this.schema.isAbstract(type) ? this.schema.possibleTypes(type) : [type]);
    const lists = items.join(', ');
    for (const field of declared.fields) {
      const owners = items.filter((type) => types(type).some((each) => !!this.schema.field(each, field)));
      if (!owners.length) {
        at(`${operation.name} declares stableUnder naming ${field}, which ${items.length > 1 ? 'none of its lists\' items has' : `its list's ${lists} does not have`}: ` +
          `as written it says nothing of ${lists}, and a change of the field meant would ask the list again. Name a field of ${lists}` +
          `${this.schema.nearestField(items.flatMap(types), field)}.`, 'field-of-type');
        continue;
      }
      const shown = owners.some((type) => this.identityOf(type).includes(field) ||
        (selectionsOn(this.schema, document, type, (each) => this.identityOf(each)) ?? []).some((entry) => /^[_A-Za-z][_0-9A-Za-z]*/.exec(entry)?.[0] === field));
      if (!shown) {
        at(`${operation.name} declares stableUnder naming ${owners.join(', ')}.${field}, which its list does not select: a mutation that changes it leaves ` +
          'the list alone and the screen shows nothing of it. That is right where the list\'s filter and order do not depend on it; check the name ' +
          'is the one meant, as a typo of a field the list shows would leave that field out of stableUnder.', 'selected-field', 'warning');
      }
    }
  }

  /** The artifact compiled code holds for an operation (`{ kind, name, id, document, ... }`). */
  protected artifact(operation: OperationIR, linked: LinkedOperation, options: { strip: boolean; verify: boolean; guard: boolean; pages: boolean }): Record<string, unknown> {
    if (linked.derived) {
      // Its pages are sent by the route each parent's result notes on the entity (see `routes`).
      return { kind: linked.kind, name: linked.name, feed: { path: [], keys: operation.feed?.keys ?? [], type: operation.feed?.type, via: 'path' } };
    }
    const artifact: Record<string, unknown> = { kind: linked.kind, name: linked.name, id: linked.id };
    // The variables of the config's operation directives: the runtime gives them the client's values.
    const directives = linked.directiveVariables?.length
      ? Object.fromEntries(linked.directiveVariables.map((variable) => [variable.name, [variable.directive, variable.argument]] as const))
      : undefined;
    if (directives) artifact.directives = directives;
    if (!options.strip) artifact.document = linked.sent;
    else if (linked.kind === 'query') {
      // Without its document, the runtime still finds the lists an insert goes into by their arguments.
      const fields = listFieldsOf(linked.names ? linked.document : linked.sent, this.schema.schema);
      if (fields) artifact.fields = fields;
    }
    // Fields sent under keys of their own (see own-names.ts): the runtime gives them their names back.
    if (linked.names) artifact.names = linked.names;
    if (linked.typenames.length) artifact.typenames = linked.typenames;
    // What is asked again after a mutation: the places it can hold each keyed type.
    if (linked.places) Object.assign(artifact, compactPlaces(linked.places));
    const types = { schema: this.schema.schema, scalars: this.config.scalars };
    if (options.verify) {
      const bound = this.linkBindings.get(linked);
      const contexts = Object.fromEntries(linked.variables.flatMap((variable) =>
        (variable.ambient?.contexts.length ? [[variable.name, [...variable.ambient.contexts]] as const] : [])));
      const info = verifyInfo(linked.document, types, bound?.bindings ?? new Map(), bound?.specialized, contexts);
      if (info) artifact.verify = info;
    } else if (options.guard) {
      const info = guardInfo(linked.document, types);
      if (info) artifact.verify = info;
    }
    if (operation.optimistic) artifact.optimistic = operation.optimistic;
    if (operation.patch) artifact.patch = operation.patch;
    // A nested feed's pages operation: how the runtime finds the entity in its data.
    if (operation.feed) artifact.feed = { path: operation.feed.path, keys: operation.feed.keys, type: operation.feed.type, via: operation.feed.via };
    if (linked.entities) artifact.entities = linked.entities;
    // An insert's object, by where the result holds it: null at each, the call inserted nothing.
    if (linked.inserted) artifact.inserted = Object.fromEntries(Object.entries(linked.inserted).map(([type, place]) => [type, place.paths]));
    // Lists asked again whatever refetch says: a page reads what the row changes and the client cannot write.
    if (linked.counted) artifact.counted = linked.counted;
    if (linked.kind === 'query') {
      const nullable = nullableShapes(this.schema, linked.document, (type) => this.identityOf(type));
      if (nullable) artifact.nullable = nullable;
      if (linked.skip) artifact.skip = linked.skip;
      // A feed's pages: the key fields of the objects they can contain, which a feed shows once each.
      if (options.pages) {
        const keys = Object.fromEntries(linked.typenames.map((type) => [type, this.identityOf(type)] as const).filter(([, names]) => names.length));
        if (Object.keys(keys).length) artifact.keys = keys;
        // Where its lists are, for a page function whose value does not hold them as the data has them.
        const lists = pageLists(this.schema, linked.document, (type) => this.identityOf(type));
        if (lists.length) artifact.lists = lists;
        // What its membership depends on as far as the compiler can know: never stable at run time (`stableUnder`).
        if (linked.pagedBy?.length) artifact.pagedBy = linked.pagedBy;
      }
      // A query's own stableUnder, and what its lists are asked by (see `stays` in the runtime's rule).
      if (linked.listedBy && Array.isArray(linked.stableUnder)) {
        artifact.stableUnder = linked.stableUnder;
        if (linked.listedBy.length) artifact.pagedBy = linked.listedBy;
      }
      if (linked.guards.length) artifact.guards = linked.guards;
      // Its parts (`@defer`): where each arrives, for the runtime to tell a first part from the answer.
      // A part's retry (see later.ts): its operation, and what the runtime reads off the part's object.
      if (linked.parts?.length) {
        artifact.parts = linked.parts.map((part) => {
          const retry = linked.retries?.find((way) => way.label === part.label)?.retry;
          return retry ? { ...part, retry: { name: retry.name, id: retry.id, ...(directives ? { directives } : {}), ...(options.strip ? {} : { document: retry.sent }), ...(retry.names ? { names: retry.names } : {}), by: retry.by, keys: retry.keys, variables: retry.variables } } : part;
        });
      }
    }
    // Later pages of nested feeds without a key lookup, by the path this query took to their entity.
    if (linked.routes?.length) {
      artifact.routes = linked.routes.map((route) => ({
        feed: route.feed,
        path: route.path,
        bind: route.bind,
        pages: this.artifact(route.operation, route.pages, { ...options, pages: true }),
      }));
    }
    return artifact;
  }
}
