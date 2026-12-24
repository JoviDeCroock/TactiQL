/**
 * The operations snapshot: every request the app can send, field by field, with what a
 * reviewer needs beside each field and the document alone does not say (where it is read,
 * how many times it is fetched, why a mutation's response carries it). A `.graphql` file
 * the compiler keeps current (`tactiql codegen`, the dev plugins) and `tactiql check` compares,
 * so that a pull request's own diff shows what a change costs. `tactiql diff` reads two of
 * them (the base's with `git show`) and says the change in words (see `diffSnapshots` in snapshot-diff.ts).
 *
 * The format, which `parseSnapshot` reads back:
 *
 *     # TodoListQuery · query · src/TodoList.tsx › TodoList · id 6b5e6908aeb0
 *     query TodoListQuery($limit: Int) {
 *       #@ read at src/TodoList.tsx › TodoList
 *       todos(limit: $limit) {  # list
 *         #@ read at src/TodoItem.tsx › TodoItem · from src/TodoList.tsx › TodoList `todo`
 *         text  # per item of todos(limit: $limit)
 *       }
 *     }
 *     # after this mutation: TodoListQuery asked again: list of Todo
 *
 * One field is one line, and its provenance the `#@` line just above it, as a comment
 * stands above the code it is about: a read added is the field's line and that one.
 * Fragments are flattened into the operation (a field's cost depends on where it lands, not
 * on the fragment it was written in), aliases left out unless two siblings need them,
 * `__typename` left out.
 *
 * Places are a module and the named functions around the code, outermost first
 * (`src/TodoItem.tsx › TodoItem › onToggle`), never line numbers: a line added above a
 * read changes no byte of the file, and the file changes when a read moves to another
 * function. Reads of a field in one place are one entry. `tactiql diff` compiles the working
 * tree and shows the lines there (`lines`, `line`: never written to the file).
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { readSourceText } from '../shared/source-text.ts';
import { dirname, relative, resolve, sep } from 'node:path';
import {
  getNullableType,
  isListType,
  Kind,
  parse,
  type DocumentNode,
  type FieldNode as GraphQLFieldNode,
  type FragmentDefinitionNode,
  type OperationDefinitionNode,
  type SelectionSetNode,
} from 'graphql';
import type { Compiler } from '../compiler/compiler.ts';
import type { LinkedOperation, ModuleDependencies } from '../compiler/compiler-types.ts';
import type { ResolvedConfig } from '../project/config.ts';
import type { Diagnostic } from '../diagnostics/diagnostics.ts';
import { insertReasons, patchAsks, patchReaches, removeReasons } from '../link/list-asks.ts';
import { feedNote, placeOfRemoved } from '../link/refetch-rule.ts';
import { askedOnce, droppedGuard } from './guard-notes.ts';
import { keyedSitesIn, type KeyedSite } from './why.ts';
import { retryLine } from '../link/later.ts';
import { runSteps, type Steps } from '../shared/steps.ts';
import { fieldModules, operationFields, readIndex, readIndexSteps, type FieldBecause, type FieldRow, type ReadBecause, type ReadIndex } from './fields.ts';
import type { SelectionSet, SpreadNode } from '../ir.ts';
import { during } from '../shared/doing.ts';
import { listLabel, listLimit, type ListStep } from './list-bounds.ts';
import { printInline } from '../shared/print.ts';

/** The label of a snapshot's `# <Later> X: a retry asks ...` line. */
export const retryLabel = (line: string) => /^<Later> (\S+):/.exec(line)?.[1] ?? line;
/** A retry line of a part asked alone: its retry operation is sent, and persisted with the query. */
export const retriedAlone = (line: string) => /^<Later> \S+: a retry asks the part alone/.test(line);
/** The retry operation a retry line names (`... : Live_Comments_retry · id a8324bb2329d`). */
export const retryNameOf = (line: string) => / (\S+) · id \w+$/.exec(line)?.[1];
/**
 * Whether `to` is `from` with directories in front, or `from` is `to` with them: the name of a
 * module that took the directories telling it apart from another of its file name, or gave
 * them back (`Live_Comments`, `later_Live_Comments`).
 */
export const movedName = (from: string, to: string) => from !== to && (to.endsWith(`_${from}`) || from.endsWith(`_${to}`));
/** The files a field's `#@` line names (`read at src/List.tsx › Row · from ...`). */
export const filesOf = (provenance: string | undefined) => [...(provenance ?? '').matchAll(/([^\s,`·]+\.[cm]?[jt]sx?) › /g)].map((match) => match[1]!);
/** The file of an operation's place (`src/List.tsx › List`, or `src/List.tsx:4`). */
export const fileOfPlace = (at: string) => at.split(' › ')[0]!.replace(/:\d+$/, '');

/**
 * What a reviewer is told about a field fetched for every item of a list because one item
 * was picked out of it, and the way out. The guide's "Costs to know" (docs/guide/queries.md) says the same.
 */
export const LIST_ITEM_COST =
  'the object comes out of the list, so each item may be the one. ' +
  'When the schema fetches one item by id, pass the id instead (`<TodoDetails id={id} />`) and start a query there.';

/** A spread site that picks one item out of a list: `todos.find(...)`, `todos.at(0)`, `todos[index]`. */
export const PICKED = /\.(find|findLast|at)\(|\w\s*\[[^\]]+\]\s*$/;

export const SNAPSHOT_HEADER = [
  '# tactiql operations: every request this app sends, field by field. Generated: do not edit.',
  '# `tactiql codegen` and the dev plugins keep it current, `tactiql check` fails when it is not.',
  '# A merge conflict here: run `tactiql codegen`. What a change costs, in words: `tactiql diff`.',
  '# After a field: `list`, and `up to` how many items its first, last, limit or take asks',
  '# (`unbounded`: none); `per item of` the lists it is under, `at most` how many objects when',
  '# two or more multiply; why no read selects it (key, for other queries, ...). Above it, `#@`:',
  '# where it is read, as module › function, and a guard it is fetched whatever it says',
  '# (TACTIQL1342). No line numbers: a line added above a read changes nothing here.',
  '# `__typename` is left out.',
];

export interface SnapshotField {
  /** The field as printed, without the alias: `comments(first: 2) @include(if: $show)`; `... on Todo` for a type condition. */
  text: string;
  depth: number;
  /** Whether a selection set follows (`{`). */
  open: boolean;
  /** What follows the field: `list`, `per item of todos(limit: $limit)`, `key`, `when ...`. */
  notes: string[];
  /** The `#@` line: where it is read, from where, for whom, by place (`src/TodoItem.tsx › TodoItem`). */
  provenance?: string;
  /** The same with `file:line` for each place, from the compiled working tree: what `tactiql diff` shows. Not in the file. */
  lines?: string;
}

export interface SnapshotOperation {
  name: string;
  kind: string;
  /** `src/TodoList.tsx › TodoList`: where it starts. */
  at: string;
  /** `src/TodoList.tsx:12`, from the compiled working tree. Not in the file. */
  line?: string;
  /** The persisted id's first 12 characters: a view of the id, never read back as one. */
  id: string;
  /** `query TodoListQuery($limit: Int)` */
  signature: string;
  fields: SnapshotField[];
  /** A mutation: what each query that can hold its types does after it (`tactiql print <mutation>`), and the queries a call's `patch` makes asked again. */
  after: string[];
  /** `startQuery(todo)`: how often it is asked, from where its object is handed (`asked once per item of todos that renders Details`). */
  asked?: string[];
  /** A query with parts: what a `<Later>`'s retry of each asks (`<Later> X: a retry asks the part alone, ...`): its retry operation is persisted with it. */
  retries?: string[];
}

export interface Snapshot {
  operations: SnapshotOperation[];
}

/** The project's snapshot file when it keeps one: the config names it, or the file is there (`snapshot` not `false`). */
export function snapshotFile(config: Pick<ResolvedConfig, 'snapshot'>): string | undefined {
  const snapshot = config.snapshot;
  if (!snapshot) return undefined;
  return snapshot.explicit || existsSync(snapshot.file) ? snapshot.file : undefined;
}

/** The snapshot as `tactiql codegen` writes it, and what the file holds (undefined: no file). */
export interface SnapshotState {
  file: string;
  text: string;
  current: string | undefined;
}

/** What the project's snapshot should be, and is; undefined when it keeps none (or `force`: the file it would be). */
export function snapshotState(compiler: Compiler, operations: readonly LinkedOperation[], force = false): SnapshotState | undefined {
  const file = force ? compiler.config.snapshot?.file : snapshotFile(compiler.config);
  if (!file) return undefined;
  return { file, text: renderSnapshot(snapshotOf(compiler, operations)), current: readSnapshot(file) };
}

/** Writes the snapshot when the file is not that already (so a watcher sees no change). Whether it wrote. */
export function writeSnapshot(state: SnapshotState): boolean {
  if (state.current === state.text) return false;
  mkdirSync(dirname(state.file), { recursive: true });
  writeFileSync(state.file, state.text);
  state.current = state.text;
  return true;
}

/** The project's other files of a file's base name, both as the snapshot names files (relative to the root): what a rename note says caused it. */
export function namesakesIn(compiler: Compiler): (file: string) => string[] {
  const root = compiler.config.root;
  return (file) => compiler.namesakesOf(resolve(root, file)).map((other) => relative(root, other).split(sep).join('/'));
}

/** The snapshot of these operations (those only tests start are left out, as in the manifest). */
export function snapshotOf(compiler: Compiler, linked: readonly LinkedOperation[]): Snapshot {
  const operations = appOperations(linked);
  const reads = readIndex(compiler, compiler.readingModules());
  const places = placesOf(compiler);
  return assemble(compiler, operations.map((operation) =>
    during({ task: 'writing the snapshot of', operation: operation.name, file: operation.file }, () => partOf(compiler, operation, reads, places))));
}

/**
 * The sections of these operations alone, their reads found for them only (`readIndex` told the operations): what their
 * own modules decide. What other operations add is not right in it: a mutation's `after this mutation` lines and `for
 * other queries` notes, a `startQuery(todo)`'s `asked once per` lines (see `editCost`). No check: the modules the
 * operations are made of.
 */
export function sectionsOf(compiler: Compiler, linked: readonly LinkedOperation[]): Snapshot {
  const operations = appOperations(linked);
  const reads = readIndex(compiler, fieldModules(operations), { operations });
  const places = placesOf(compiler);
  return assemble(compiler, operations.map((operation) =>
    during({ task: 'writing the snapshot of', operation: operation.name, file: operation.file }, () => partOf(compiler, operation, reads, places))));
}

/** The operations a snapshot lists: none only tests start, each name and document once, in order. */
function appOperations(linked: readonly LinkedOperation[]): LinkedOperation[] {
  const unique = new Map<string, LinkedOperation>();
  for (const operation of linked) if (!operation.test && !unique.has(`${operation.name} ${operation.id}`)) unique.set(`${operation.name} ${operation.id}`, operation);
  return [...unique.values()].sort((a, b) => compare(a.name, b.name) || compare(a.id, b.id));
}

const placesOf = (compiler: Compiler) => new Places(compiler, (file: string) => relative(compiler.config.root, file) || file);

/**
 * What an operation's section is made of that its own modules decide (its file, its
 * dependencies, the modules of its fragments: `files`): the fields and their reads, by place
 * and by line, where its fragments are spread from, where it starts. What other operations
 * add (a mutation's `for other queries` and `after this mutation`) is not in it.
 */
interface Part {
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
}

function partOf(compiler: Compiler, operation: LinkedOperation, reads: ReadIndex, places: Places, depends?: (file: string) => ModuleDependencies): Part {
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

/** The snapshot of these parts. With `sections`, a part's section is kept there, and taken from there while the part is the same (a mutation's or a subscription's never: what other queries read is in it). */
function assemble(compiler: Compiler, parts: readonly Part[], sections?: WeakMap<Part, SnapshotOperation>): Snapshot {
  return runSteps(assembleSteps(compiler, parts, sections));
}

/** `assemble` in steps: a step makes one operation's section (or finds who asks one query again by its key). */
function* assembleSteps(compiler: Compiler, parts: readonly Part[], sections?: WeakMap<Part, SnapshotOperation>): Steps<Snapshot> {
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
  const typesText = (types: readonly string[]) => `[${types.map((type) => `'${type}'`).join(', ')}]`;
  const reasons = new Map<string, string[]>();
  const patched = new Set<string>();
  const add = (query: string, reason: string) => reasons.set(query, [...new Set([...(reasons.get(query) ?? []), reason])]);
  const { rows } = compiler.afterMutation(operation, queries);
  // A call's `refetch` decides in place of the cache's rule (an insert's list is asked whatever it says).
  // An insert asks its own list (below), not what the cache's rule would: `refetch` decides those.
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
      for (const query of queries) if (query.typenames.includes(type)) add(query.name, `when it holds the ${type.charAt(0).toLowerCase()}${type.slice(1)} the call removes: ${type} removed`);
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
        else if (operation.removesFromFeeds.includes(query.name)) add(query.name, `when it holds the ${type.charAt(0).toLowerCase()}${type.slice(1)} the call removes: ${type} removed`);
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

/**
 * The snapshot of a running build (dev servers, watch builds), kept up to date from the
 * modules a change compiles again rather than by checking the whole project after each:
 * the sections of the operations whose modules (their own, their dependencies, their
 * fragments') changed are made again, those of the others kept, a mutation whose shared
 * fields changed (`Compiler.sharedReadsChanged`) linked again, and a mutation's lines that
 * depend on other queries made from the kept parts. The same text as `snapshotOf` of a whole
 * check (the build session's tests compare them after each edit).
 */
export class SnapshotTracker {
  private compiler: Compiler;
  /** By operation name; none until `reset`, and after a change it cannot follow. */
  private parts: Map<string, Part> | undefined;
  private sections = new WeakMap<Part, SnapshotOperation>();
  constructor(compiler: Compiler) {
    this.compiler = compiler;
  }

  /** From a check of the whole project; undefined (and nothing kept) when it has errors. */
  reset(result: { diagnostics: readonly Diagnostic[]; operations: readonly LinkedOperation[] }): Snapshot | undefined {
    return runSteps(this.resetSteps(result));
  }

  /** `reset` in steps: a step finds one module's reads, or makes one operation's part or section. */
  *resetSteps(result: { diagnostics: readonly Diagnostic[]; operations: readonly LinkedOperation[] }): Steps<Snapshot | undefined> {
    this.parts = undefined;
    if (result.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) return undefined;
    const operations = appOperations(result.operations);
    const depends = this.dependsOf();
    const reads = yield* readIndexSteps(this.compiler, this.compiler.readingModules());
    const places = placesOf(this.compiler);
    const parts = new Map<string, Part>();
    for (const operation of operations) {
      yield;
      parts.set(operation.name, partOf(this.compiler, operation, reads, places, depends));
    }
    return yield* this.snapshotSteps(parts);
  }

  /** What each module's output depends on now (see `Compiler.dependencyOf`), once per module. */
  private dependsOf(): (file: string) => ModuleDependencies {
    const known = new Map<string, ModuleDependencies>();
    return (file) => {
      let depends = known.get(file);
      if (!depends) known.set(file, (depends = this.compiler.dependencyOf(file)));
      return depends;
    };
  }

  /** Whether `update` can follow a change (a whole check made the parts, and none since failed). */
  get ready(): boolean {
    return !!this.parts;
  }

  /**
   * After the compiler took these files' changes (saved, created, deleted, and the modules
   * compiled again because of them): the snapshot, from a check of only the modules the
   * changed operations are made of. Undefined when one of them has errors: then nothing is
   * kept, and the next snapshot is from a whole check (`reset`).
   */
  update(files: Iterable<string>, reached: Iterable<string> = []): Snapshot | undefined {
    return runSteps(this.updateSteps(files, reached));
  }

  /**
   * `update` in steps: a step analyses or links one module of the check, finds one module's reads, or makes one
   * operation's part or section. The parts it makes replace the tracker's once the snapshot is made: steps left
   * undone (the session drops them when a change comes) change nothing.
   */
  *updateSteps(files: Iterable<string>, reached: Iterable<string> = []): Steps<Snapshot | undefined> {
    const previous = this.parts;
    if (!previous) return undefined;
    const changed = new Set(files);
    if (!changed.size) return yield* this.snapshotSteps(previous);
    // The modules the change can alter by what each depended on, as a build session finds those it
    // handed out (`reached`: the modules the changed ones reach through imports, before and after).
    const near = new Set(reached);
    const touched = new Set<Part>();
    for (const part of previous.values()) {
      if ([...part.files].some((file) => changed.has(file)) || (!!part.depends && this.compiler.changes(part.depends, changed, near))) touched.add(part);
    }
    const stale = [...previous.values()].filter((part) => touched.has(part));
    // A subscription's event, and under `mutationResults: 'shared'` a mutation's result, select
    // what queries elsewhere do: when that changed, linked again, its reads (in modules that did
    // not change) kept.
    const relinked: Part[] = [];
    if ([...previous.values()].some((part) => !touched.has(part) && this.compiler.readsFieldIndex(part.operation))) yield* this.compiler.sharedFieldsSteps();
    for (const part of previous.values()) {
      if (touched.has(part)) continue;
      yield;
      if (this.compiler.sharedReadsChanged(part.operation)) relinked.push(part);
    }
    // An operation whose modules did not change keeps its reads, whatever brings its module into the check.
    const kept = new Map([...previous.values()].filter((part) => !touched.has(part)).map((part) => [part.operation.name, part]));
    const scope = new Set<string>();
    for (const file of [...changed, ...[...stale, ...relinked].map((part) => part.operation.file)]) {
      yield;
      if (this.compiler.analyze(file)) scope.add(file);
    }
    const result = yield* this.compiler.checkSteps([...scope]);
    if (result.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
      this.parts = undefined;
      return undefined;
    }
    // The operations of the modules checked, as they are now: they replace those the modules had.
    const fresh = appOperations(result.operations.filter((operation) => scope.has(operation.file)));
    const parts = new Map(previous);
    for (const [name, part] of parts) if (scope.has(part.operation.file) || changed.has(part.operation.file)) parts.delete(name);
    // A name another module's operation has: how the two are named is the whole project's to say.
    if (fresh.some((operation) => parts.has(operation.name))) return yield* this.resetSteps(yield* this.compiler.checkSteps());
    // A function no operation includes any longer, or that a changed module hands on: whether its reads are lost is the
    // whole project's to say too (TACTIQL1020).
    const now = [...[...parts.values()].filter((part) => !fresh.some((operation) => operation.name === part.operation.name)).map((part) => part.operation), ...fresh];
    const included = new Set(now.flatMap((operation) => operation.fragments.map((fragment) => `${fragment.file}\0${fragment.name}`)));
    const left = stale.flatMap((part) => part.operation.fragments).filter((fragment) => !included.has(`${fragment.file}\0${fragment.name}`)).map((fragment) => fragment.file);
    yield;
    if (this.compiler.mayLoseReads(changed, left, now)) return yield* this.resetSteps(yield* this.compiler.checkSteps());
    // Those whose modules changed (or that are new): their reads found again, in their modules only.
    const found = fresh.filter((operation) => {
      const part = kept.get(operation.name);
      return !part || [operation.file, ...operation.dependencies, ...fieldModules([operation])].some((file) => !part.files.has(file));
    });
    // Their reads found again where a read can land in them: their modules and their fragments', and the
    // modules their output depends on (a function given its data in another module, whose parameter is a
    // structural type, reads it there), as a whole check finds them reading every module.
    const depends = this.dependsOf();
    const sources = new Set(this.compiler.sourceFiles());
    const readers = [...fieldModules(found), ...found.flatMap((operation) => depends(operation.file).files.filter((file) => sources.has(file)))];
    const reads = found.length ? yield* readIndexSteps(this.compiler, readers, { operations: found }) : new Map();
    const places = placesOf(this.compiler);
    for (const operation of fresh) {
      const part = kept.get(operation.name);
      // Its modules and its document the same: all of it is.
      if (part && !found.includes(operation) && part.operation.id === operation.id) {
        parts.set(operation.name, part);
        continue;
      }
      yield;
      parts.set(operation.name, partOf(this.compiler, operation, found.includes(operation) || !part ? reads : part.reads, places, depends));
    }
    return yield* this.snapshotSteps(parts);
  }

  /** The snapshot of these parts, which the tracker keeps from then on. */
  private *snapshotSteps(parts: Map<string, Part>): Steps<Snapshot> {
    const sorted = [...parts.values()].sort((a, b) => compare(a.operation.name, b.operation.name) || compare(a.operation.id, b.operation.id));
    const snapshot = yield* assembleSteps(this.compiler, sorted, this.sections);
    this.parts = parts;
    return snapshot;
  }
}

export const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** A place in the code, as the file names it (`src/TodoItem.tsx › TodoItem`), and as `tactiql diff` shows it (`src/TodoItem.tsx:28`). */
interface Site {
  place: string;
  line: string;
}

/**
 * Places by offset: a module, then the named functions around the offset, outermost first
 * (see `ModuleAnalysis.enclosingFunctions`).
 */
class Places {
  private compiler: Compiler;
  readonly display: (file: string) => string;
  constructor(compiler: Compiler, display: (file: string) => string) {
    this.compiler = compiler;
    this.display = display;
  }

  place(file: string, offset: number): string {
    const names = this.compiler.analyze(file)?.enclosingFunctions(offset) ?? [];
    return [this.display(file), ...names].join(' › ');
  }

  /** ` › selected (state)` for a read through the state of a `useState` the compiler follows (see `stateOf`), else nothing. */
  state(file: string, offset: number): string {
    const analysis = this.compiler.analyze(file);
    const read = analysis?.readAt(offset);
    const state = read && analysis!.stateOf(read.start, read.end);
    return state ? ` › ${state.name} (state)` : '';
  }

  line(file: string, offset: number): string {
    const text = this.compiler.analyze(file)?.sourceText ?? '';
    return `${this.display(file)}:${text.slice(0, offset).split('\n').length}`;
  }

  /** A 1-based line and column, as reads have them, as an offset. */
  offset(file: string, line: number, column: number): number {
    const text = this.compiler.analyze(file)?.sourceText ?? '';
    let at = 0;
    for (let current = 1; current < line; current++) {
      const next = text.indexOf('\n', at);
      if (next < 0) break;
      at = next + 1;
    }
    return at + column - 1;
  }
}

/** Where an operation starts in its module. */
function startOf(compiler: Compiler, operation: LinkedOperation): number {
  return compiler.analyze(operation.file)?.operations.find((each) => each.name === operation.name)?.start ?? 0;
}

/** The reads of a field row by place (one entry for every read in one place), sorted; each with its first line. */
function readSites(row: FieldRow, places: Places): Site[] {
  const sites = new Map<string, { line: string; at: number }>();
  for (const entry of row.because) {
    if (entry.kind !== 'read' && entry.kind !== 'structural') continue;
    const read = entry as ReadBecause;
    const offset = places.offset(read.file, read.line, read.column);
    const place = places.place(read.file, offset) + places.state(read.file, offset);
    const known = sites.get(place);
    if (!known || read.line < known.at) sites.set(place, { line: `${places.display(read.file)}:${read.line}`, at: read.line });
  }
  return [...sites].map(([place, { line }]) => ({ place, line })).sort((a, b) => compare(a.place, b.place));
}

/** `read at a, b and 3 more`, by place for the file and by line for the diff. */
function listed(sites: readonly Site[], max: number): { place: string; line: string } {
  const list = (key: 'place' | 'line') => {
    const all = sites.map((site) => site[key]);
    return all.length > max ? `${all.slice(0, max).join(', ')} and ${all.length - max} more` : all.join(', ');
  };
  return { place: list('place'), line: list('line') };
}

/**
 * The guards a field is fetched whatever they say: those of its reads the query cannot keep as
 * conditions, when every read has one (`ignoredGuard`, as `print --fields` has it). In the
 * TACTIQL1342 note's words, by place (no line number) and by line (where the guard is decided).
 */
function guardSites(row: FieldRow, places: Places): Site[] {
  const out = new Map<string, Site>();
  for (const entry of row.because) {
    if ((entry.kind !== 'read' && entry.kind !== 'structural') || !entry.ignoredGuard) continue;
    const guard = entry.ignoredGuard;
    const at = guard.passed ?? guard;
    const key = `${at.file}:${at.line}:${at.column}`;
    if (out.has(key)) continue;
    const { subject } = droppedGuard(guard);
    const whom = guard.list ? ` for every item of ${guard.list}` : '';
    const words = (reason: string) => `fetched${whom} whatever ${subject} says (${reason})`;
    out.set(key, {
      place: `${words(droppedGuard(guard, true).reason)} in ${places.place(at.file, places.offset(at.file, at.line, at.column))}`,
      line: `${words(droppedGuard(guard).reason)} at ${places.display(at.file)}:${at.line}`,
    });
  }
  return [...out.values()].sort((a, b) => compare(a.place, b.place));
}

/** Where each fragment of an operation is first spread (`src/AllTodos.tsx › AllTodos \`todos.find(...)\``), and at which response path. */
function spreadSites(compiler: Compiler, operation: LinkedOperation, places: Places): Map<string, Site & { path: string }> {
  const sites = new Map<string, Site & { path: string }>();
  const seen = new Set<string>();
  const walk = (set: SelectionSet | undefined, file: string, path: string) => {
    if (!set) return;
    for (const field of set.fields.values()) walk(field.set, file, path ? `${path}.${field.key}` : field.key);
    for (const inline of set.inline.values()) walk(inline, file, path);
    for (const spread of set.spreads.values()) visit(spread, file, path);
  };
  const visit = (spread: SpreadNode, file: string, path: string) => {
    if (!sites.has(spread.name)) {
      const analysis = compiler.analyze(file);
      if (analysis) {
        const text = analysis.sourceText.slice(spread.start, spread.end).replace(/\s+/g, ' ').trim();
        const short = `\`${text.length > 48 ? `${text.slice(0, 45)}...` : text}\``;
        sites.set(spread.name, { place: `${places.place(file, spread.start)} ${short}`, line: `${places.line(file, spread.start)} ${short}`, path });
      }
    }
    if (seen.has(`${spread.file} ${spread.name}`)) return;
    seen.add(`${spread.file} ${spread.name}`);
    const fragment = compiler.analyze(spread.file)?.fragments.get(spread.name);
    if (fragment) walk(fragment.set, fragment.file, path);
  };
  const analysis = compiler.analyze(operation.file);
  const ir = analysis?.operations.find((each) => each.name === operation.name);
  if (ir) walk(ir.set, ir.file, '');
  return sites;
}

interface Node {
  /** Identity among its siblings: `name(args)`, or `... on Type`. */
  key: string;
  name: string;
  alias?: string;
  args: string;
  directives: Set<string>;
  on: string;
  /** The response key path, for the field rows. */
  path: string;
  list: boolean;
  /** What its limit arguments say (list-bounds.ts): of the list it is, or of the list without arguments it holds (`edges`). */
  limit: Pick<ListStep, 'limit' | 'variable' | 'by'>;
  inline?: string;
  children: Node[];
}

const REASONS: Partial<Record<FieldBecause['kind'], (entry: FieldBecause) => string>> = {
  key: () => 'key',
  cache: () => 'for the cache',
  otherQueries: () => 'for other queries',
  feed: (entry) => `first page of ${(entry as { feed: string }).feed}`,
  entity: (entry) => `how ${(entry as { feed: string }).feed} finds its entity`,
  // A field an inserted value writes, selected on the object that takes its place (`selected for the inserted value`).
  optimistic: (entry) => ((entry as { list?: string }).list === 'the inserted value' ? 'in an inserted value' : 'in an optimistic value'),
};

/** A field's note where a part of the response (`<Later>`, `@defer`) starts, and where the first part comes back inside one. */
export const LATER_NOTE = 'later, in part ';
export const FIRST_PART_NOTE = 'with the first part';
/**
 * A field's note when the schema deprecates it, `deprecated`, or, on an interface or union whose own field is not,
 * the types that do: `deprecated on Todo`. `tactiql diff` says a request that adds one, and a field that now has one.
 */
export const DEPRECATED_NOTE = 'deprecated';
export const isDeprecatedNote = (note: string) => note === DEPRECATED_NOTE || note.startsWith(`${DEPRECATED_NOTE} on `);
function deprecatedNote(schema: Compiler['schema'], on: string, name: string): string | undefined {
  if (schema.field(on, name)?.deprecationReason != null) return DEPRECATED_NOTE;
  if (!schema.isAbstract(on)) return undefined;
  const types = schema.possibleTypes(on).filter((type) => schema.field(type, name)?.deprecationReason != null);
  return types.length ? `${DEPRECATED_NOTE} on ${[...types].sort(compare).join(', ')}` : undefined;
}

/** What a list of objects' limit argument says: `up to 50`, `up to $limit`, or `unbounded` (list-bounds.ts). */
export const boundNote = (limit: Pick<ListStep, 'limit' | 'variable' | 'by'>): string =>
  limit.by === 'argument' ? `up to ${limit.limit}` : limit.by === 'variable' ? `up to $${limit.variable}` : 'unbounded';

/** The fields of an operation's document, fragments flattened, in a stable order, with their notes. */
function fieldsOf(
  compiler: Compiler,
  operation: LinkedOperation,
  rowOf: (path: string, on: string, field: string) => FieldRow | undefined,
  context: {
    spreads: Map<string, Site & { path: string }>;
    sites: (row: FieldRow) => Site[];
    guards: (row: FieldRow) => Site[];
    shared: (on: string, field: string) => Site[];
  },
): SnapshotField[] {
  const { schema } = compiler;
  const document: DocumentNode = parse(operation.document);
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of document.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
  const definition = document.definitions.find((each): each is OperationDefinitionNode => each.kind === Kind.OPERATION_DEFINITION)!;
  const rootType = { query: schema.queryType, mutation: schema.mutationType, subscription: schema.subscriptionType }[operation.kind] ?? operation.kind;

  const merge = (into: Node[], set: SelectionSetNode, on: string, path: string, spreads: readonly string[]) => {
    for (const selection of set.selections) {
      if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = fragments.get(selection.name.value);
        if (!fragment || spreads.includes(fragment.name.value)) continue;
        const type = fragment.typeCondition.name.value;
        if (type === on) merge(into, fragment.selectionSet, on, path, [...spreads, fragment.name.value]);
        else merge(inlineOf(into, type, on, path).children, fragment.selectionSet, type, path, [...spreads, fragment.name.value]);
        continue;
      }
      if (selection.kind === Kind.INLINE_FRAGMENT) {
        const type = selection.typeCondition?.name.value ?? on;
        if (type === on) merge(into, selection.selectionSet, on, path, spreads);
        else merge(inlineOf(into, type, on, path).children, selection.selectionSet, type, path, spreads);
        continue;
      }
      const field = selection as GraphQLFieldNode;
      if (field.name.value === '__typename') continue;
      const args = field.arguments?.length ? `(${field.arguments.map(printInline).join(', ')})` : '';
      const key = `${field.name.value}${args}`;
      const responseKey = field.alias?.value ?? field.name.value;
      const at = path ? `${path}.${responseKey}` : responseKey;
      let node = into.find((each) => !each.inline && each.key === key);
      const type = schema.field(on, field.name.value)?.type;
      if (!node) {
        node = {
          key, name: field.name.value, args, directives: new Set(), on, path: at,
          list: !!type && isListType(getNullableType(type)), limit: listLimit(schema, on, field), children: [],
          ...(field.alias ? { alias: field.alias.value } : {}),
        };
        into.push(node);
      }
      node.directives.add((field.directives ?? []).map(printInline).join(' '));
      if (field.selectionSet) merge(node.children, field.selectionSet, namedType(type) ?? on, at, spreads);
    }
  };
  const inlineOf = (into: Node[], type: string, on: string, path: string): Node => {
    let node = into.find((each) => each.inline === type);
    if (!node) {
      node = { key: `... on ${type}`, name: '', args: '', directives: new Set(['']), on, path, list: false, limit: { by: 'unbounded' }, inline: type, children: [] };
      into.push(node);
    }
    return node;
  };
  const top: Node[] = [];
  merge(top, definition.selectionSet, rootType, '', []);

  const out: SnapshotField[] = [];
  /** `part`: the part of the response the parent arrives with (`<Later>`), said once where a part starts. */
  const emit = (nodes: Node[], depth: number, lists: readonly { label: string; path: string; limit?: number | undefined }[], parent?: Node, part?: string) => {
    const sorted = [...nodes].sort((a, b) => (a.inline ? 1 : 0) - (b.inline ? 1 : 0) || compare(a.key, b.key));
    const names = new Map<string, number>();
    for (const node of sorted) if (!node.inline) names.set(node.name, (names.get(node.name) ?? 0) + 1);
    for (const node of sorted) {
      if (node.inline) {
        out.push({ text: node.key, depth, open: true, notes: [] });
        emit(node.children, depth + 1, lists, parent, part);
        continue;
      }
      const row = rowOf(node.path, node.on, node.name);
      // Printed as written when every place selects it the same way; otherwise when it is fetched.
      const directive = node.directives.size === 1 ? [...node.directives][0]! : '';
      const alias = node.alias && (names.get(node.name) ?? 0) > 1 ? `${node.alias}: ` : '';
      const text = `${alias}${node.name}${node.args}${directive ? ` ${directive}` : ''}`;
      // A list without arguments in an object with them (a connection's `edges`): the page size is the object's.
      const { label, limitedBy } = listLabel(node, parent);
      const notes: string[] = [];
      // The schema deprecates it (the reason is in the schema, and in TACTIQL1372 at each read).
      const deprecated = deprecatedNote(schema, node.on, node.name);
      if (deprecated) notes.push(deprecated);
      if (node.list) notes.push('list');
      // A list of objects: up to how many items its limit argument asks (by name, see list-bounds.ts), the variable
      // that sets it, or that it has none. A list of scalars is left bare: nothing is fetched per item of it.
      if (node.list && node.children.length) notes.push(boundNote(limitedBy.limit));
      if (lists.length) {
        notes.push(`per item of ${lists.map((list) => list.label).join(' › ')}`);
        // For how many objects at most, when every list above it, and its own, has a number and there are two or more
        // (one is in its label already).
        const factors = [...lists.map((list) => list.limit), ...(node.list && node.children.length ? [limitedBy.limit.limit] : [])];
        if (factors.length > 1 && factors.every((factor) => factor !== undefined)) notes.push(`at most ${factors.reduce((product, factor) => product! * factor!, 1)}`);
      }
      if (row?.when && !directive) notes.push(`when ${row.when}`);
      // Selected in two parts: it arrives with whichever comes first.
      const own = row ? row.parts?.join(' or ') : part;
      if (own !== part) notes.push(own ? `${LATER_NOTE}${own}` : FIRST_PART_NOTE);
      for (const entry of row?.because ?? []) {
        const reason = REASONS[entry.kind]?.(entry);
        if (reason && !notes.includes(reason)) notes.push(reason);
      }
      // Each part by place (the file) and by line (the diff).
      const parts: { place: string; line: string }[] = [];
      const sites = row ? context.sites(row) : [];
      if (sites.length) {
        const read = listed(sites, 4);
        parts.push({ place: `read at ${read.place}`, line: `read at ${read.line}` });
      }
      // Under a list: where the data was first handed on inside the list's items, which says
      // whether every item is read or one picked out of them (`todos.find(...)`).
      // The innermost list that has one, so a field of a nested list says where its outer item came from.
      if (lists.length && row) {
        // Each read's: the first spread of its way in (`via`, outermost first) inside the list. Of
        // two reads', the shallower; of two as deep, the one handing on every item (it is why every
        // item has the field), then by place: not the order the reads were found in.
        const picked = (site: Site) => PICKED.test(site.place.replace(/`$/, '').replace(/^[^`]*`/, ''));
        const better = (a: Site & { path: string }, b: Site & { path: string }) =>
          a.path.length - b.path.length || Number(picked(a)) - Number(picked(b)) || compare(a.place, b.place);
        let best: (Site & { path: string }) | undefined;
        for (const { path: list } of [...lists].reverse()) {
          for (const entry of row.because) {
            if (entry.kind !== 'read' && entry.kind !== 'structural') continue;
            let first: (Site & { path: string }) | undefined;
            for (const name of entry.via) {
              const spread = context.spreads.get(name);
              if (spread && (spread.path === list || spread.path.startsWith(`${list}.`)) && (!first || spread.path.length < first.path.length)) first = spread;
            }
            if (first && (!best || better(first, best) < 0)) best = first;
          }
          if (best) break;
        }
        if (best) parts.push({ place: `from ${best.place}`, line: `from ${best.line}` });
      }
      // A guard the query cannot keep: why every row pays for it (the TACTIQL1342 note, in its words).
      if (row) for (const guard of context.guards(row)) parts.push({ place: guard.place, line: guard.line });
      if (row?.because.some((entry) => entry.kind === 'otherQueries')) {
        const shared = context.shared(node.on, node.name);
        if (shared.length) {
          const named = listed(shared, 3);
          const label = `for other queries (${node.on}.${node.name}): `;
          parts.push({ place: label + named.place, line: label + named.line });
        }
      }
      out.push({
        text, depth, open: node.children.length > 0, notes,
        ...(parts.length ? { provenance: parts.map((part) => part.place).join(' · '), lines: parts.map((part) => part.line).join(' · ') } : {}),
      });
      if (node.children.length) emit(node.children, depth + 1, node.list ? [...lists, { label, path: node.path, limit: limitedBy.limit.limit }] : lists, node, own);
    }
  };
  emit(top, 1, []);
  return out;
}

function namedType(type: unknown): string | undefined {
  let current = type as { ofType?: unknown; name?: string } | undefined;
  while (current && current.ofType) current = current.ofType as typeof current;
  return current?.name;
}

/** The snapshot as its file holds it. */
export function renderSnapshot(snapshot: Snapshot): string {
  const lines = [...SNAPSHOT_HEADER];
  for (const operation of snapshot.operations) {
    lines.push('', `# ${operation.name} · ${operation.kind} · ${operation.at} · id ${operation.id}`, `${operation.signature} {`);
    const closing: number[] = [];
    for (const field of operation.fields) {
      while (closing.length && closing.at(-1)! >= field.depth) lines.push(`${'  '.repeat(closing.pop()!)}}`);
      const indent = '  '.repeat(field.depth);
      // Above the field it is about, at its indent.
      if (field.provenance) lines.push(`${indent}#@ ${field.provenance}`);
      lines.push(`${indent}${field.text}${field.open ? ' {' : ''}${field.notes.length ? `  # ${field.notes.join(' · ')}` : ''}`);
      if (field.open) closing.push(field.depth);
    }
    while (closing.length) lines.push(`${'  '.repeat(closing.pop()!)}}`);
    lines.push('}');
    for (const after of operation.after) lines.push(`# after this mutation: ${after}`);
    for (const asked of operation.asked ?? []) lines.push(`# ${asked}`);
    for (const retry of operation.retries ?? []) lines.push(`# ${retry}`);
  }
  return `${lines.join('\n')}\n`;
}

const HEADER = /^# (\S+) · (\w+) · (.+) · id (\w+)$/;

/**
 * Which characters of a snapshot line are outside GraphQL strings (`"..."`, `"""..."""`). A string
 * argument may hold any text, `  # `, ` · `, ` › `, ` @`, `)` or ` {` among it: the readers below look
 * for those only outside strings.
 */
function outsideStrings(text: string): boolean[] {
  const out = new Array<boolean>(text.length).fill(true);
  for (let at = 0; at < text.length; at++) {
    let end: number;
    if (text.startsWith('"""', at)) {
      const close = text.slice(at + 3).search(/(?<!\\)"""/);
      end = close < 0 ? text.length : at + close + 6;
    } else if (text[at] === '"') {
      end = at + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      end = Math.min(end + 1, text.length);
    } else continue;
    out.fill(false, at, end);
    at = end - 1;
  }
  return out;
}

/** Where `needle` first is in `text` outside its strings, from `from`; -1 when it is not. */
export function indexOutside(text: string, needle: string, from = 0): number {
  const outside = outsideStrings(text);
  for (let at = text.indexOf(needle, from); at >= 0; at = text.indexOf(needle, at + 1)) if (outside[at]) return at;
  return -1;
}

/** `text` split at each `separator` outside its strings. */
export function splitOutside(text: string, separator: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (let at = indexOutside(text, separator); at >= 0; at = indexOutside(text, separator, at + separator.length)) {
    out.push(text.slice(from, at));
    from = at + separator.length;
  }
  return [...out, text.slice(from)];
}

/** A field's line, its indentation taken off: its text, whether its selection opens (` {`), its notes (`  # a · b`). */
function fieldLine(line: string): { text: string; open: boolean; notes: string[] } {
  const hash = indexOutside(line, '  # ');
  let text = hash < 0 ? line : line.slice(0, hash);
  const open = text.endsWith(' {') && outsideStrings(text)[text.length - 1]!;
  if (open) text = text.slice(0, -2);
  return { text, open, notes: hash < 0 || hash + 4 === line.length ? [] : splitOutside(line.slice(hash + 4), ' · ') };
}

/**
 * Where a line of a snapshot leaves GraphQL's brackets open: the depth past its end, outside
 * strings (`"..."`, `"""..."""`). A field's ` {` (its selection opens) is not one.
 */
function openBrackets(text: string): number {
  let depth = 0;
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!;
    if (text.startsWith('"""', at)) {
      const end = text.slice(at + 3).search(/(?<!\\)"""/);
      if (end < 0) return depth + 1;
      at += end + 5;
    } else if (char === '"') {
      let end = at + 1;
      while (end < text.length && text[end] !== '"' && text[end] !== '\n') end += text[end] === '\\' ? 2 : 1;
      at = end;
    } else if (char === '(' || char === '[' || (char === '{' && !(depth === 0 && text[at - 1] === ' ' && /^(?: {2}#.*)?$/s.test(text.slice(at + 1))))) depth++;
    else if (char === ')' || char === ']' || char === '}') depth = Math.max(0, depth - 1);
  }
  return depth;
}

/**
 * A field's or a signature's line with each argument list (or variable definitions) on one line, as
 * `printInline` writes it: a snapshot written by a version that let graphql-js's printer wrap them
 * (past 80 columns, and a block string) holds them over several lines.
 */
function oneLine(text: string): string {
  let out = '';
  let from = 0;
  for (let at = 0; at < text.length; at++) {
    if (text[at] !== '(') continue;
    // The list this parenthesis opens, to the one that closes it.
    let end = at + 1;
    while (end <= text.length && openBrackets(text.slice(at, end)) > 0) end++;
    const span = text.slice(at, end);
    if (span.includes('\n')) {
      out += text.slice(from, at) + reprinted(span);
      from = end;
    }
    at = end - 1;
  }
  return out + text.slice(from);
}

function reprinted(span: string): string {
  try {
    const field = (parse(`{ f${span} }`).definitions[0] as OperationDefinitionNode).selectionSet.selections[0] as GraphQLFieldNode;
    return `(${field.arguments!.map(printInline).join(', ')})`;
  } catch {}
  try {
    const operation = parse(`query Q${span} { f }`).definitions[0] as OperationDefinitionNode;
    return `(${operation.variableDefinitions!.map(printInline).join(', ')})`;
  } catch {}
  return span.replace(/\n\s*/g, ' ');
}

/**
 * The snapshot's lines, a field or signature that graphql-js's printer wrapped over several joined
 * into one (see `oneLine`). Comment lines are not joined: a `#@` line quotes code, which may be cut.
 */
function snapshotLines(text: string): string[] {
  const lines = text.split('\n');
  const out: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    let line = lines[index]!;
    // Never joined: a `#@` line quotes code cut at a length (`query.collections({ options: ...`),
    // whose brackets may stay open; joined, it would take the field lines after it.
    if (/^\s*#/.test(line)) {
      out.push(line);
      continue;
    }
    let next = index + 1;
    let joined = line;
    while (openBrackets(joined) > 0 && next < lines.length && !HEADER.test(lines[next]!)) joined += `\n${lines[next++]}`;
    if (joined !== line && openBrackets(joined) === 0) {
      line = oneLine(joined);
      index = next - 1;
    }
    out.push(line);
  }
  return out;
}

/** Reads a snapshot file back (the base's, for `tactiql diff`), also one written before arguments were kept on one line. */
export function parseSnapshot(text: string): Snapshot {
  const operations: SnapshotOperation[] = [];
  let current: SnapshotOperation | undefined;
  /** A `#@` line: the provenance of the field on the next line. */
  let pending: string | undefined;
  const lines = snapshotLines(text);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const header = HEADER.exec(line);
    if (header) {
      const signature = (lines[++index] ?? '').replace(/ \{$/, '');
      current = { name: header[1]!, kind: header[2]!, at: header[3]!, id: header[4]!, signature, fields: [], after: [] };
      operations.push(current);
      pending = undefined;
      continue;
    }
    if (!current) continue;
    const after = /^# after this mutation: (.*)$/.exec(line);
    if (after) {
      current.after.push(after[1]!);
      continue;
    }
    const asked = /^# (asked (?:once|\d+ times \([^)]*\)) per .*)$/.exec(line);
    if (asked) {
      (current.asked ??= []).push(asked[1]!);
      continue;
    }
    const retry = /^# (<Later> \S+: a retry asks .*)$/.exec(line);
    if (retry) {
      (current.retries ??= []).push(retry[1]!);
      continue;
    }
    const provenance = /^\s*#@ (.*)$/.exec(line);
    if (provenance) {
      pending = provenance[1]!;
      continue;
    }
    if (/^\s*\}$/.test(line) || !line.trim() || /^#/.test(line)) continue;
    const indent = /^ +/.exec(line)?.[0];
    if (!indent) continue;
    const field = fieldLine(line.slice(indent.length));
    current.fields.push({
      ...field, depth: indent.length / 2,
      ...(pending !== undefined ? { provenance: pending } : {}),
    });
    pending = undefined;
  }
  return { operations };
}

/** The snapshot file of a project, if it has one: its text without a byte order mark (see source-text.ts). */
export function readSnapshot(file: string): string | undefined {
  try {
    return readSourceText(file);
  } catch {
    return undefined;
  }
}
