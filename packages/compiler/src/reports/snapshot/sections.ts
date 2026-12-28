/** The sections of a snapshot: what each operation's is made of (`Part`), the parts put together, and the lines that depend on other operations. */
import { relative } from 'node:path';
import { Kind, type OperationDefinitionNode, parse } from 'graphql';
import type { LinkedOperation, ModuleDependencies } from '../../compiler/compiler-types.ts';
import type { Compiler } from '../../compiler/compiler.ts';
import { retryLine } from '../../link/later.ts';
import { insertReasons, patchAsks, patchReaches, removeReasons, typesText } from '../../link/list-asks.ts';
import { feedNote, placeOfRemoved, theObject } from '../../link/refetch-rule.ts';
import { printInline } from '../../shared/print.ts';
import { runSteps, type Steps } from '../../shared/steps.ts';
import { fieldModules, type FieldRow, operationFields, type ReadIndex } from '../fields.ts';
import { askedOnce } from '../guard-notes.ts';
import { type KeyedSite, keyedSitesIn } from '../why.ts';
import { compare, type Snapshot, type SnapshotOperation } from './format.ts';
import { guardSites, Places, readSites, type Site, spreadSites, startOf } from './places.ts';
import { fieldsOf } from './selections.ts';

/** The operations a snapshot lists: none only tests start, each name and document once, in order. */
export function appOperations(linked: readonly LinkedOperation[]): LinkedOperation[] {
  const unique = new Map<string, LinkedOperation>();
  for (const operation of linked) if (!operation.test && !unique.has(`${operation.name} ${operation.id}`)) unique.set(`${operation.name} ${operation.id}`, operation);
  return [...unique.values()].sort((a, b) => compare(a.name, b.name) || compare(a.id, b.id));
}

export const placesOf = (compiler: Compiler) => new Places(compiler, (file: string) => relative(compiler.config.root, file) || file);

/**
 * What an operation's section is made of that its own modules decide (its file, its
 * dependencies, the modules of its fragments: `files`): the fields and their reads, by place
 * and by line, where its fragments are spread from, where it starts. What other operations
 * add (a mutation's `for other queries` and `after this mutation`) is not in it.
 */
export interface Part {
  operation: LinkedOperation;
  files: ReadonlySet<string>;
  /** What its module's output depended on when it was made (see `Compiler.dependencyOf`): a change can alter it without touching `files`. */
  depends?: ModuleDependencies;
  /** The reads that land in it, by response path (its entry of the `ReadIndex`): they change only with `files`. */
  reads: ReadIndex;
  rows: FieldRow[];
  sites: Map<FieldRow, Site[]>;
  /** The guards each field is fetched whatever they say (`ignoredGuard`), in the TACTIQL1342 note's words. */
  guards: Map<FieldRow, Site[]>;
  spreads: Map<string, Site & { path: string }>;
  at: string;
  line: string;
  /**
   * Whether its module asks a query again by its key (`startQuery(todo)`, `keyedQueries`), from the analysis it was made
   * with: a part is made again whenever its module, or what its output depends on, changed.
   */
  keyed: boolean;
  /**
   * Who else is where its fields are read: the modules its reads are in now, and the members its modules hand their data
   * to (`memberKey`). A module saved that is one of the first, or reads one of the second, changes them, though nothing
   * the operation is made of did. Of a snapshot a build keeps only.
   */
  readers?: { readonly files: ReadonlySet<string>; readonly members: ReadonlySet<string> };
}

/** A member as `Part.readers` has it: its name and the file declaring it, whichever of the name there it is. */
export const memberKey = (field: string, declaration: string): string => `${field}\0${declaration.slice(0, declaration.lastIndexOf(':'))}`;

/** `Part.readers` of an operation, whose modules are analysed by now. */
export function readersOf(compiler: Compiler, operation: LinkedOperation, reads: ReadIndex): Part['readers'] {
  const members = fieldModules([operation]).flatMap((file) =>
    (compiler.analyze(file)?.structural ?? []).flatMap(({ field, declarations }) => declarations.map((declaration) => memberKey(field, declaration))));
  const files = [...(reads.get(operation.name)?.values() ?? [])].flatMap((because) => because.flatMap((each) => ('file' in each ? [each.file] : [])));
  return { files: new Set(files), members: new Set(members) };
}

export function partOf(compiler: Compiler, operation: LinkedOperation, reads: ReadIndex, places: Places, depends?: (file: string) => ModuleDependencies): Part {
  const own: ReadIndex = new Map([[operation.name, reads.get(operation.name) ?? new Map()]]);
  const rows = operationFields(compiler, operation, own).rows;
  const start = startOf(compiler, operation);
  return {
    operation,
    files: new Set([operation.file, ...operation.dependencies, ...fieldModules([operation])]),
    ...(depends ? { depends: depends(operation.file) } : {}),
    reads: own,
    rows,
    sites: new Map(rows.map((row) => [row, readSites(row, places)])),
    guards: new Map(rows.map((row) => [row, guardSites(row, places)])),
    spreads: spreadSites(compiler, operation, places),
    at: places.place(operation.file, start),
    line: places.line(operation.file, start),
    keyed: !!compiler.analyze(operation.file)?.keyedQueries().length,
  };
}

/** The snapshot of these parts. */
export function assemble(compiler: Compiler, parts: readonly Part[]): Snapshot {
  return runSteps(assembleSteps(compiler, parts));
}

/**
 * `assemble` in steps: a step makes one operation's section (or finds who asks one query again by its key). With
 * `sections`, a part's section is kept there, and taken from there while the part is the same (a mutation's or a
 * subscription's never: what other queries read is in it).
 */
export function* assembleSteps(compiler: Compiler, parts: readonly Part[], sections?: WeakMap<Part, SnapshotOperation>): Steps<Snapshot> {
  // Where queries read each field of a type: what puts it in the result of a subscription, or of a mutation under `mutationResults: 'shared'`.
  const queryReads = new Map<string, Map<string, string>>();
  for (const part of parts) {
    if (part.operation.kind !== 'query') continue;
    for (const row of part.rows) {
      const sites = part.sites.get(row)!;
      if (!sites.length) continue;
      const key = `${row.on}.${row.field}`;
      const map = queryReads.get(key) ?? new Map<string, string>();
      for (const site of sites) if (!map.has(site.place)) map.set(site.place, site.line);
      queryReads.set(key, map);
    }
  }
  const queries = parts.filter((part) => part.operation.kind === 'query').map((part) => part.operation);
  // How often each `startQuery(todo)` is asked: from where every other query hands it its object. Not kept with
  // the section: it changes with the modules that render the component, not with its own.
  // Only when a module with a query asks one again by its key: finding that out again would analyze every one of them.
  const asked = parts.some((part) => part.operation.kind === 'query' && part.keyed) ? yield* askedLines(compiler, queries) : new Map<string, string[]>();
  const withAsked = (section: SnapshotOperation): SnapshotOperation => {
    const lines = asked.get(section.name);
    return lines?.length ? { ...section, asked: lines } : section;
  };

  const operations: SnapshotOperation[] = [];
  for (const part of parts) {
    const { operation } = part;
    // A mutation's result and a subscription's event list where queries read their shared fields (`for other queries`): those reads change with other parts.
    const kept = operation.kind === 'query' ? sections?.get(part) : undefined;
    if (kept) {
      operations.push(withAsked(kept));
      continue;
    }
    yield;
    const byId = new Map(part.rows.map((row) => [`${row.path}|${row.on}|${row.field}`, row]));
    const fields = fieldsOf(compiler, operation, (path, on, field) => byId.get(`${path}|${on}|${field}`), {
      spreads: part.spreads,
      sites: (row) => part.sites.get(row) ?? [],
      guards: (row) => part.guards.get(row) ?? [],
      shared: (on, field) => [...(queryReads.get(`${on}.${field}`) ?? [])].map(([place, line]) => ({ place, line })).sort((a, b) => compare(a.place, b.place)),
    });
    const document = parse(operation.document);
    const definition = document.definitions.find((each): each is OperationDefinitionNode => each.kind === Kind.OPERATION_DEFINITION)!;
    // With the config's operation directives, which the client's `directives` give values (`@inContext(country: $inContext_country)`).
    const variables = (definition.variableDefinitions?.length ? `(${definition.variableDefinitions.map(printInline).join(', ')})` : '') +
      (definition.directives ?? []).map((each) => ` ${printInline(each)}`).join('');
    const after = operation.kind === 'mutation' ? afterLines(compiler, operation, queries) : [];
    const section: SnapshotOperation = {
      name: operation.name,
      kind: operation.kind,
      at: part.at,
      line: part.line,
      id: operation.id.slice(0, 12),
      signature: `${operation.kind} ${operation.name}${variables}`,
      fields,
      after,
      ...(operation.retries?.length ? { retries: operation.retries.map(retryLine) } : {}),
    };
    sections?.set(part, section);
    operations.push(withAsked(section));
  }
  return { operations };
}

/** The `# asked once per ...` lines of each `startQuery(todo)` operation, by name (none: a project without one). */
function* askedLines(compiler: Compiler, queries: readonly LinkedOperation[]): Steps<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const sites = new Map<string, KeyedSite[]>();
  for (const query of queries) {
    yield;
    const ir = compiler.analyze(query.file)?.operations.find((each) => each.name === query.name);
    // A definition's too (defineQuery): its readers render the rows where it is fetched.
    if (!ir) continue;
    for (const site of keyedSitesIn(compiler, ir)) {
      const name = site.query.operation.name;
      sites.set(name, [...(sites.get(name) ?? []), site]);
    }
  }
  for (const [name, each] of sites) out.set(name, askedOnce(each));
  return out;
}

/**
 * The reasons that always hold first, then those under one condition (`when ...: rule`)
 * together, where the first of them is: a condition reads as covering what follows it.
 */
function grouped(reasons: readonly string[]): string[] {
  const out: string[] = reasons.filter((reason) => !reason.startsWith('when '));
  reasons = reasons.filter((reason) => reason.startsWith('when '));
  const at = new Map<string, number>();
  for (const reason of reasons) {
    const when = /^(when [^:]*): (.*)$/.exec(reason);
    const index = when ? at.get(when[1]!) : undefined;
    if (when && index !== undefined) out[index] = `${out[index]}, ${when[2]}`;
    else {
      if (when) at.set(when[1]!, out.length);
      out.push(reason);
    }
  }
  return out;
}

/**
 * A mutation's `# after this mutation:` lines: what each query that can hold its types does
 * after it (`afterMutation`, as `tactiql print` has it), and the queries a call's `patch` makes
 * asked again (`patchReaches`): those that read a field it writes, `patch writes Todo.done` as
 * the request log names it.
 */
/**
 * The snapshot's `# after this mutation:` lines of a mutation of the project, as its section has them: from a whole check
 * (every query, once per snapshot). For an editor's mutation lens (`resolveLens`).
 */
export function afterMutationLines(compiler: Compiler, name: string): string[] | undefined {
  const operations = appOperations(compiler.check().operations);
  const operation = operations.find((each) => each.name === name && each.kind === 'mutation');
  return operation && afterLines(compiler, operation, operations.filter((each) => each.kind === 'query'));
}

function afterLines(compiler: Compiler, operation: LinkedOperation, queries: readonly LinkedOperation[]): string[] {
  const refetch = operation.refetch ?? { kind: 'none' as const };
  const reasons = new Map<string, string[]>();
  const patched = new Set<string>();
  const add = (query: string, reason: string) => reasons.set(query, [...new Set([...(reasons.get(query) ?? []), reason])]);
  const { rows } = compiler.afterMutation(operation, queries);
  // A call's `refetch` decides in place of the cache's rule (an insert's list is asked whatever it says).
  const ruled = refetch.kind === 'none' || refetch.kind === 'unknown';
  const left = new Map<string, string>();
  for (const row of rows) {
    if (!ruled) {
      left.set(row.query, refetch.kind === 'false' ? 'refetch: false' : refetch.kind === 'types' && refetch.types.length ? `it holds none of the types refetch: ${typesText(refetch.types)} names` : 'refetch: [] names no type');
      continue;
    }
    if (row.outcome === 'patched') patched.add(row.query);
    // A feed asked for its list alone: the data decides, unless its call writes no stableUnder.
    const feed = row.feed && !('pagedBy' in row.feed) ? feedNote(row.feed) : undefined;
    // An empty list or a null link of a type the call removes is not asked for it (as print says).
    for (const why of row.why.filter((each) => !placeOfRemoved(each, operation.removes))) {
      const when = why.when ?? (feed?.may ? feed.when : undefined);
      add(row.query, `${when ? `${when}: ` : ''}${why.rule}`);
    }
  }
  if (refetch.kind === 'none') {
    // `remove`: a query that holds the removed object is asked again (the request log's `Todo removed`).
    for (const type of operation.removes ?? []) {
      for (const query of queries) if (query.typenames.includes(type)) add(query.name, `when it holds ${theObject(type)} the call removes: ${type} removed`);
    }
    // `remove: { from: list }`: the queries that hold that list.
    for (const target of operation.removesFromLists ?? []) {
      for (const query of queries) {
        for (const reason of removeReasons([target], query)) add(query.name, reason.asked === 'yes' ? reason.why : `when it holds the list the call removes from: ${reason.why.replace(/ \(when .*\)$/, '')}`);
      }
    }
    // `remove: { from: feed }`: that feed alone.
    for (const type of operation.removesFromFeed ?? []) {
      for (const query of queries) {
        if (!query.pagedBy || !query.typenames.includes(type)) continue;
        // A feed the compiler follows to its startPages(): that one, where it holds the object.
        if (!operation.removesFromFeeds) add(query.name, `when it is the feed the call removes from: ${type} removed`);
        else if (operation.removesFromFeeds.includes(query.name)) add(query.name, `when it holds ${theObject(type)} the call removes: ${type} removed`);
      }
    }
  }
  if (refetch.kind === 'types') {
    for (const query of queries) {
      const named = query.typenames.filter((type) => refetch.types.includes(type));
      if (named.length) {
        add(query.name, `refetch: ${typesText(refetch.types)} names ${named.join(', ')}`);
        left.delete(query.name);
      }
    }
  }
  // The lists the call inserts into: asked whatever `refetch` says (`inserts into Query.todos`).
  for (const query of queries) {
    for (const reason of insertReasons(operation.insertsInto ?? [], query)) {
      const conditional = /^(.*) \((when .*)\)$/.exec(reason.why);
      add(query.name, conditional ? `${conditional[2]}: ${conditional[1]}` : reason.why);
      left.delete(query.name);
    }
  }
  const typenamesOf = (name: string) => queries.find((query) => query.name === name)?.typenames ?? [];
  for (const reach of operation.patch ? patchReaches(compiler.schema, operation.patch, operation.entities, queries) : []) {
    for (const ask of patchAsks(reach, operation, typenamesOf)) {
      if (ask.asked === 'no') continue;
      add(ask.query, `patch writes ${reach.field}${reach.carried ? ' unless the result carries it' : ''}`);
      left.delete(ask.query);
    }
  }
  // `refetch` a variable: what the rule asks, unless what the call gives at run time says otherwise.
  const may = refetch.kind === 'unknown' ? ` (unless refetch \`${refetch.text}\` says otherwise)` : '';
  return [...new Set([...reasons.keys(), ...patched, ...left.keys()])].map((query) => {
    const why = reasons.get(query);
    if (why?.length) {
      // The rule's reasons, then the patch's: `list of Todo; patch writes Todo.done`.
      // One condition once: `when the result's text is not what the feed shows: list of Todo, link to User from Todo`.
      const rule = grouped(why.filter((each) => !each.startsWith('patch writes ')));
      const patch = why.filter((each) => each.startsWith('patch writes '));
      return `${query}: asked again: ${[rule.join(', '), patch.join(', ')].filter(Boolean).join('; ')}${may}`;
    }
    return left.has(query) ? `${query}: not asked again: ${left.get(query)}` : `${query}: patched`;
  }).sort();
}
