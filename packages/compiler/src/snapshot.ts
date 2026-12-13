/**
 * The operations snapshot: every request the app can send, field by field, with what a
 * reviewer needs beside each field and the document alone does not say (where it is read,
 * how many times it is fetched, why a mutation's response carries it). A `.graphql` file
 * the compiler keeps current (`tactiql codegen`, the dev plugins) and `tactiql check` compares,
 * so that a pull request's own diff shows what a change costs. `tactiql diff` reads two of
 * them (the base's with `git show`) and says the change in words (see `diffSnapshots`).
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
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
import type { Compiler, LinkedOperation, ModuleDependencies } from './compiler.ts';
import { configFileOf, type ResolvedConfig } from './config.ts';
import { codes, type Diagnostic } from './diagnostics.ts';
import { feedNote, insertReasons, patchAsks, patchReaches, placeOfRemoved, removeReasons } from './refetch-rule.ts';
import { askedOnce, droppedGuard } from './guard-notes.ts';
import { keyedSitesIn, type KeyedSite } from './why.ts';
import { retryLine } from './later.ts';
import { fieldModules, operationFields, readIndex, type FieldBecause, type FieldRow, type ReadBecause, type ReadIndex } from './fields.ts';
import type { SelectionSet, SpreadNode } from './ir.ts';
import { during } from './doing.ts';
import { printInline } from './print.ts';

/** The label of a snapshot's `# <Later> X: a retry asks ...` line. */
const retryLabel = (line: string) => /^<Later> (\S+):/.exec(line)?.[1] ?? line;
/** A retry line of a part asked alone: its retry operation is sent, and persisted with the query. */
const retriedAlone = (line: string) => /^<Later> \S+: a retry asks the part alone/.test(line);
/** The retry operation a retry line names (`... : Live_Comments_retry · id a8324bb2329d`). */
export const retryNameOf = (line: string) => / (\S+) · id \w+$/.exec(line)?.[1];
/**
 * Whether `to` is `from` with directories in front, or `from` is `to` with them: the name of a
 * module that took the directories telling it apart from another of its file name, or gave
 * them back (`Live_Comments`, `later_Live_Comments`).
 */
export const movedName = (from: string, to: string) => from !== to && (to.endsWith(`_${from}`) || from.endsWith(`_${to}`));
/** The files a field's `#@` line names (`read at src/List.tsx › Row · from ...`). */
const filesOf = (provenance: string | undefined) => [...(provenance ?? '').matchAll(/([^\s,`·]+\.[cm]?[jt]sx?) › /g)].map((match) => match[1]!);
/** The file of an operation's place (`src/List.tsx › List`, or `src/List.tsx:4`). */
const fileOfPlace = (at: string) => at.split(' › ')[0]!.replace(/:\d+$/, '');

/**
 * What a reviewer is told about a field fetched for every item of a list because one item
 * was picked out of it, and the way out. The guide's "Costs to know" (docs/guide/queries.md) says the same.
 */
export const LIST_ITEM_COST =
  'the object comes out of the list, so each item may be the one. ' +
  'When the schema fetches one item by id, pass the id instead (`<TodoDetails id={id} />`) and start a query there.';

/** A spread site that picks one item out of a list: `todos.find(...)`, `todos.at(0)`, `todos[index]`. */
const PICKED = /\.(find|findLast|at)\(|\w\s*\[[^\]]+\]\s*$/;

export const SNAPSHOT_HEADER = [
  '# tactiql operations: every request this app sends, field by field. Generated: do not edit.',
  '# `tactiql codegen` and the dev plugins keep it current, `tactiql check` fails when it is not.',
  '# A merge conflict here: run `tactiql codegen`. What a change costs, in words: `tactiql diff`.',
  '# After a field: `list`, `per item of` the lists it is under, why no read selects it (key,',
  '# for other queries, ...). Above it, `#@`: where it is read, as module › function, and a',
  '# guard it is fetched whatever it says (TACTIQL1342). No line numbers: a line added above',
  '# a read changes nothing here. `__typename` is left out.',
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

/**
 * TACTIQL1340 for a snapshot file that is not what the operations are, at the first line that
 * differs, with the whole file as its fix; TACTIQL1341 at the config for one it asks for that is
 * not there.
 */
export function snapshotDiagnostic(
  config: ResolvedConfig,
  state: SnapshotState,
  display: (file: string) => string = (file) => file,
  namesakes?: (file: string) => string[],
): Diagnostic | undefined {
  if (state.current === state.text) return undefined;
  if (state.current === undefined) {
    const file = configFileOf(config) ?? state.file;
    return {
      severity: 'error',
      code: codes.snapshotMissing,
      recipe: 'run-codegen',
      message: `The config asks for the operations snapshot ${display(state.file)}, which is not there. Run "tactiql codegen" and commit it.`,
      file,
      start: 0,
      end: 0,
      line: 1,
      column: 1,
    };
  }
  const was = state.current.split('\n');
  const is = state.text.split('\n');
  let line = 0;
  while (line < was.length && was[line] === is[line]) line++;
  const start = was.slice(0, line).reduce((sum, text) => sum + text.length + 1, 0);
  const renamed = renamedNote(state, namesakes);
  return {
    severity: 'error',
    code: codes.snapshotStale,
    recipe: 'run-codegen',
    message: `${display(state.file)} is not what the operations are (from line ${line + 1}): the pull request's diff would not show what the app sends. ` +
      'Run "tactiql codegen" and commit it ("tactiql diff" says what changed).' + (renamed ? ` ${renamed}` : ''),
    file: state.file,
    start: Math.min(start, state.current.length),
    end: Math.min(start + (was[line]?.length ?? 0), state.current.length),
    line: line + 1,
    column: 1,
    fix: { description: `Write ${display(state.file)} again`, edits: [{ file: state.file, start: 0, end: state.current.length, text: state.text }] },
  };
}

/**
 * What TACTIQL1340, `tactiql codegen` and a build say of a snapshot whose names changed since it was
 * written (see `renameNote`); empty when none did, or the file does not read as a snapshot.
 * `namesakes`: the project's other files of a file's base name, what the note says caused it.
 */
export function renamedNote(state: SnapshotState, namesakes?: (file: string) => string[]): string {
  try {
    return renameNote(diffSnapshots(parseSnapshot(state.current!), parseSnapshot(state.text), namesakes));
  } catch {
    return '';
  }
}

/** How many renames a note names before it says how many more `tactiql diff` lists. */
const NOTE_RENAMES = 5;

/**
 * `Renamed, because ...: src/pages/Page.tsx, since src/admin/Page.tsx has the same file name:
 * PageQuery is now pages_PageQuery. ...`: by the module whose name took a directory (or gave it
 * back), the operations renamed, the `<Later>` parts with their retry operations, and the
 * operations that kept their name and got another persisted id with those names. Empty when no
 * name changed.
 */
export function renameNote(diff: SnapshotDiff): string {
  const groups = new Map<string, { because?: string[]; items: string[] }>();
  const add = (file: string, because: string[] | undefined, item: string) => {
    const group = groups.get(file) ?? { items: [] };
    if (!group.because?.length && because?.length) group.because = because;
    if (!group.items.includes(item)) group.items.push(item);
    groups.set(file, group);
  };
  for (const operation of diff.operations) {
    const renamed = operation.status === 'renamed' ? operation.renamed : undefined;
    if (!renamed) continue;
    const own = fileOfPlace(operation.at);
    if (renamed.from !== operation.name) add(own, renamed.because, `${renamed.from} is now ${operation.name}`);
    for (const part of renamed.parts ?? []) {
      add(part.file ?? own, part.because, `<Later> ${part.from} is now ${part.to}${part.retry ? `, its retry ${part.retry.from} now ${part.retry.to}` : ''}`);
    }
    if (renamed.from === operation.name && operation.id) {
      const kept = `${operation.name} keeps its name, its persisted id ${operation.id.before} is now ${operation.id.after}`;
      const causes = renamed.parts?.length ? renamed.parts.map((part) => ({ file: part.file ?? own, because: part.because })) : renamed.through ?? [];
      add(causes[0]?.file ?? own, causes[0]?.because, kept);
    }
  }
  if (!groups.size) return '';
  let left = NOTE_RENAMES;
  let total = 0;
  const shown: string[] = [];
  for (const [file, group] of groups) {
    total += group.items.length;
    if (left <= 0) continue;
    const items = group.items.slice(0, left);
    left -= items.length;
    const since = group.because?.length ? `, since ${group.because.join(', ')} ${group.because.length === 1 ? 'has' : 'have'} the same file name` : '';
    shown.push(`${file}${since}: ${items.join('; ')}`);
  }
  const more = total > NOTE_RENAMES ? ` And ${total - NOTE_RENAMES} more; "tactiql diff" lists them.` : '';
  return `Renamed, because a module's name takes the directories that tell it apart from another module of its file name, and gives them back when that one goes. ` +
    `${shown.join('. ')}.${more} The persisted ids changed with the names: a server that allows only known ids needs the new manifest.`;
}

/** The project's other files of a file's base name, both as the snapshot names files (relative to the root): what a rename note says caused it. */
export function namesakesIn(compiler: Compiler): (file: string) => string[] {
  const root = compiler.config.root;
  return (file) => compiler.namesakesOf(resolve(root, file)).map((other) => relative(root, other).split(sep).join('/'));
}

/** The snapshot of these operations (those only tests start are left out, as in the manifest). */
export function snapshotOf(compiler: Compiler, linked: readonly LinkedOperation[]): Snapshot {
  const operations = appOperations(linked);
  const reads = readIndex(compiler, compiler.sourceFiles());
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
  };
}

/** The snapshot of these parts. With `sections`, a part's section is kept there, and taken from there while the part is the same (a mutation's or a subscription's never: what other queries read is in it). */
function assemble(compiler: Compiler, parts: readonly Part[], sections?: WeakMap<Part, SnapshotOperation>): Snapshot {
  // Where queries read each field of a type: what puts it in a mutation's response under `mutationResults: 'shared'`.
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
  const asked = askedLines(compiler, queries);
  const withAsked = (section: SnapshotOperation): SnapshotOperation => {
    const lines = asked.get(section.name);
    return lines?.length ? { ...section, asked: lines } : section;
  };

  return {
    operations: parts.map((part) => {
      const { operation } = part;
      // A mutation's result and a subscription's event list where queries read their shared fields (`for other queries`): those reads change with other parts.
      const kept = operation.kind === 'query' ? sections?.get(part) : undefined;
      if (kept) return withAsked(kept);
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
      return withAsked(section);
    }),
  };
}

/** The `# asked once per ...` lines of each `startQuery(todo)` operation, by name (none: a project without one). */
function askedLines(compiler: Compiler, queries: readonly LinkedOperation[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const files = [...new Set(queries.map((query) => query.file))];
  if (!files.some((file) => compiler.analyze(file)?.keyedQueries().length)) return out;
  const sites = new Map<string, KeyedSite[]>();
  for (const query of queries) {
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
    this.parts = undefined;
    if (result.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) return undefined;
    const operations = appOperations(result.operations);
    const depends = this.dependsOf();
    const reads = readIndex(this.compiler, this.compiler.sourceFiles());
    const places = placesOf(this.compiler);
    this.parts = new Map(operations.map((operation) => [operation.name, partOf(this.compiler, operation, reads, places, depends)]));
    return this.snapshot();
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
    const parts = this.parts;
    if (!parts) return undefined;
    const changed = new Set(files);
    if (!changed.size) return this.snapshot();
    // The modules the change can alter by what each depended on, as a build session finds those it
    // handed out (`reached`: the modules the changed ones reach through imports, before and after).
    const near = new Set(reached);
    const touched = (part: Part) => [...part.files].some((file) => changed.has(file)) || (!!part.depends && this.compiler.changes(part.depends, changed, near));
    const stale = [...parts.values()].filter(touched);
    // Under `mutationResults: 'shared'`, a mutation's result and a subscription's event select
    // what queries elsewhere do: when that changed, linked again, its reads (in modules that did
    // not change) kept.
    const relinked = [...parts.values()].filter((part) => !touched(part) && this.compiler.sharedReadsChanged(part.operation));
    // An operation whose modules did not change keeps its reads, whatever brings its module into the check.
    const kept = new Map([...parts.values()].filter((part) => !touched(part)).map((part) => [part.operation.name, part]));
    const scope = new Set([...changed, ...[...stale, ...relinked].map((part) => part.operation.file)].filter((file) => this.compiler.analyze(file)));
    const result = this.compiler.check([...scope]);
    if (result.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
      this.parts = undefined;
      return undefined;
    }
    // The operations of the modules checked, as they are now: they replace those the modules had.
    const fresh = appOperations(result.operations.filter((operation) => scope.has(operation.file)));
    for (const [name, part] of parts) if (scope.has(part.operation.file) || changed.has(part.operation.file)) parts.delete(name);
    // A name another module's operation has: how the two are named is the whole project's to say.
    if (fresh.some((operation) => parts.has(operation.name))) return this.reset(this.compiler.check());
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
    const reads = found.length ? readIndex(this.compiler, readers, { operations: found }) : new Map();
    const places = placesOf(this.compiler);
    for (const operation of fresh) {
      const part = kept.get(operation.name);
      if (found.includes(operation) || !part) parts.set(operation.name, partOf(this.compiler, operation, reads, places, depends));
      // Its modules and its document the same: all of it is.
      else if (part.operation.id === operation.id) parts.set(operation.name, part);
      else parts.set(operation.name, partOf(this.compiler, operation, part.reads, places, depends));
    }
    return this.snapshot();
  }

  private snapshot(): Snapshot {
    const parts = [...this.parts!.values()].sort((a, b) => compare(a.operation.name, b.operation.name) || compare(a.operation.id, b.operation.id));
    return assemble(this.compiler, parts, this.sections);
  }
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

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
  inline?: string;
  children: Node[];
}

const REASONS: Partial<Record<FieldBecause['kind'], (entry: FieldBecause) => string>> = {
  key: () => 'key',
  cache: () => 'for the cache',
  otherQueries: () => 'for other queries',
  feed: (entry) => `first page of ${(entry as { feed: string }).feed}`,
  entity: (entry) => `how ${(entry as { feed: string }).feed} finds its entity`,
  optimistic: () => 'in an optimistic value',
};

/** A field's note where a part of the response (`<Later>`, `@defer`) starts, and where the first part comes back inside one. */
const LATER_NOTE = 'later, in part ';
const FIRST_PART_NOTE = 'with the first part';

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
          list: !!type && isListType(getNullableType(type)), children: [],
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
      node = { key: `... on ${type}`, name: '', args: '', directives: new Set(['']), on, path, list: false, inline: type, children: [] };
      into.push(node);
    }
    return node;
  };
  const top: Node[] = [];
  merge(top, definition.selectionSet, rootType, '', []);

  const out: SnapshotField[] = [];
  /** `part`: the part of the response the parent arrives with (`<Later>`), said once where a part starts. */
  const emit = (nodes: Node[], depth: number, lists: readonly { label: string; path: string }[], parent?: Node, part?: string) => {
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
      const notes: string[] = [];
      if (node.list) notes.push('list');
      if (lists.length) notes.push(`per item of ${lists.map((list) => list.label).join(' › ')}`);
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
      // A list without arguments in an object with them (a connection's `edges`): the page size is the object's.
      const label = !node.args && parent && !parent.list && parent.args ? `${parent.name}${parent.args}.${node.name}` : `${node.name}${node.args}`;
      if (node.children.length) emit(node.children, depth + 1, node.list ? [...lists, { label, path: node.path }] : lists, node, own);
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
function indexOutside(text: string, needle: string, from = 0): number {
  const outside = outsideStrings(text);
  for (let at = text.indexOf(needle, from); at >= 0; at = text.indexOf(needle, at + 1)) if (outside[at]) return at;
  return -1;
}

/** `text` split at each `separator` outside its strings. */
function splitOutside(text: string, separator: string): string[] {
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

/** The snapshot file of a project, if it has one. */
export function readSnapshot(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------------------
// The diff

/** Kinds of change, the most expensive first: what `--fail-on` names. */
export const CHANGE_KINDS = [
  'new-operation',
  'list-field',
  'asked',
  'unconditional',
  'first-part',
  'refetch',
  'patch',
  'field',
  'arguments',
  'shared',
  'conditional',
  'later',
  'retry',
  'patched',
  'left-alone',
  'unpatch',
  'removed-field',
  'removed-operation',
] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

export interface Change {
  kind: ChangeKind;
  /** The field (with what it selects when it came or went whole): `comments(first: 2) { author { name } body }`. */
  field?: string;
  /** The field's place: its ancestors, `todos(limit: $limit) › comments(first: 2)`. */
  path?: string;
  /** The lists it is fetched for each item of. */
  perItemOf?: string[];
  /** Where it is read, from where, for whom (the snapshot's `#@` line). */
  provenance?: string;
  /** Set when it came into a list through one item picked out of it: the way out. */
  everyItem?: string;
  /** A mutation's response: the reads elsewhere that put the field in it. */
  because?: string;
  before?: string;
  after?: string;
  /** `refetch`, `patched` and `left-alone`: the query, and why; `patch` and `unpatch`: the queries the field's readers are. */
  query?: string;
  /** A field that came inside a part of the response (`<Later>`): its label. */
  part?: string;
  /** `new-operation` and `asked`: how often a `startQuery(todo)` is asked (the snapshot's `# asked once per ...`). */
  asked?: string[];
  /** `new-operation` and `retry`: what a `<Later>`'s retry of each part asks (the snapshot's `# <Later> ...` lines). */
  retries?: string[];
}

export interface OperationDiff {
  name: string;
  kind: string;
  at: string;
  status: 'added' | 'removed' | 'changed' | 'renamed';
  /**
   * `renamed`: the operation of the same place, kind and request that had another name: its
   * module's name took a directory because another module of its base name came (`because`,
   * the project's other files of that base name, the new ones where it can tell).
   */
  renamed?: {
    /** Its name before: its own when it kept it, and only names in its document changed (`parts`, `through`). */
    from: string;
    because?: string[];
    /** Its `<Later>` parts whose label took a directory with the module of the part's component, with their retry operations. */
    parts?: PartRename[];
    /** It kept its name, and its document changed only with the names of these modules (a fragment it spreads): their files. */
    through?: { file: string; because?: string[] }[];
  };
  /** The persisted id's prefix, before and after: changed whenever the document is. */
  id?: { before: string; after: string };
  changes: Change[];
}

export interface SnapshotDiff {
  operations: OperationDiff[];
}

/** A `<Later>` part whose label changed with its module's name, and its retry operation's name. */
export interface PartRename {
  from: string;
  to: string;
  retry?: { from: string; to: string };
  /** The file of the part's component, whose module's name changed; `because`, its namesakes. */
  file?: string;
  because?: string[];
}

interface Flat {
  key: string;
  parent: string;
  field: SnapshotField;
  /** The field's name and arguments, without directives. */
  bare: string;
  ancestors: string[];
  /** The part of the response it arrives with (`<Later>`); absent: the first. */
  part?: string;
}

/** The fields of an operation by their place: the ancestors' bare texts and their own. */
function flatten(operation: SnapshotOperation): Map<string, Flat> {
  const out = new Map<string, Flat>();
  const stack: string[] = [];
  const parts: (string | undefined)[] = [];
  for (const field of operation.fields) {
    stack.length = field.depth - 1;
    parts.length = field.depth - 1;
    const bare = bareOf(field.text);
    const ancestors = [...stack];
    const key = [...ancestors, bare].join(' › ');
    const note = field.notes.find((each) => each.startsWith(LATER_NOTE) || each === FIRST_PART_NOTE);
    const part = note === undefined ? parts.at(-1) : note === FIRST_PART_NOTE ? undefined : note.slice(LATER_NOTE.length);
    out.set(key, { key, parent: ancestors.join(' › '), field, bare, ancestors, ...(part ? { part } : {}) });
    stack.push(bare);
    parts.push(part);
  }
  return out;
}

/** A field's text without its directives and alias: what it is, whatever its condition. */
const bareOf = (text: string) => {
  const own = text.replace(/^\w+: /, '');
  const at = indexOutside(own, ' @');
  return at < 0 ? own : own.slice(0, at);
};
/** Its directives, as written after its arguments (` @include(if: $a)`). */
const directivesOf = (text: string) => {
  const own = text.replace(/^\w+: /, '');
  const at = indexOutside(own, ' @');
  return at < 0 ? '' : own.slice(at).trim();
};
const nameOf = (bare: string) => bare.replace(/\(.*$/, '');

/** A field with what it selects, on one line: `comments(first: 2) { author { name } body }`. */
function folded(flat: Map<string, Flat>, key: string): string {
  const children = [...flat.values()].filter((each) => each.parent === key);
  const own = flat.get(key)!;
  if (!children.length) return own.bare;
  return `${own.bare} { ${children.map((child) => folded(flat, child.key)).join(' ')} }`;
}

const perItem = (field: SnapshotField): string[] => {
  const note = field.notes.find((each) => each.startsWith('per item of '));
  return note ? splitOutside(note.slice('per item of '.length), ' › ') : [];
};

/**
 * What changed between two snapshots, operation by operation, the most expensive first.
 * `namesakes`: the other files of a file's base name (the place's file, as the snapshot names
 * it), what a renamed operation's `because` says.
 */
export function diffSnapshots(before: Snapshot, after: Snapshot, namesakes?: (file: string) => string[]): SnapshotDiff {
  const old = new Map(before.operations.map((operation) => [operation.name, operation]));
  const now = new Map(after.operations.map((operation) => [operation.name, operation]));
  const operations: OperationDiff[] = [];
  const renames = renamesOf(before, after, old, now);
  const existed = (name: string) => old.has(name) && now.has(name);
  for (const operation of after.operations) {
    const from = renames.get(operation.name);
    if (from) {
      const parts = partRenames(from, operation, namesakes);
      const because = namesakes?.(fileOfPlace(operation.at)) ?? [];
      operations.push({
        name: operation.name,
        kind: operation.kind,
        at: operation.line ?? operation.at,
        status: 'renamed',
        renamed: { from: from.name, ...(because.length ? { because } : {}), ...(parts.length ? { parts } : {}) },
        ...(from.id !== operation.id ? { id: { before: from.id, after: operation.id } } : {}),
        changes: parts.length ? diffOperation(relabeled(from, parts, 'before'), relabeled(operation, parts, 'after'), existed) : diffOperation(from, operation, existed),
      });
      continue;
    }
    const previous = old.get(operation.name);
    if (!previous) {
      // Its parts' retry operations are said on its line: requests of its own, persisted with it.
      const alone = (operation.retries ?? []).filter(retriedAlone);
      operations.push({ name: operation.name, kind: operation.kind, at: operation.line ?? operation.at, status: 'added', changes: [{ kind: 'new-operation', field: rootsOf(operation), ...(operation.asked?.length ? { asked: operation.asked } : {}), ...(alone.length ? { retries: alone } : {}) }] });
      continue;
    }
    // A query in both snapshots: one that came or went is its own change (new-operation, removed-operation).
    // Its parts' labels that changed with their modules' names are a rename, not a change of what it asks.
    const parts = partRenames(previous, operation, namesakes);
    const changes = parts.length ? diffOperation(relabeled(previous, parts, 'before'), relabeled(operation, parts, 'after'), existed) : diffOperation(previous, operation, existed);
    if (!changes.length && previous.id === operation.id) continue;
    operations.push({
      name: operation.name,
      kind: operation.kind,
      at: operation.line ?? operation.at,
      status: parts.length ? 'renamed' : 'changed',
      ...(parts.length ? { renamed: { from: operation.name, parts } } : {}),
      ...(previous.id !== operation.id ? { id: { before: previous.id, after: operation.id } } : {}),
      changes,
    });
  }
  // A query that kept its name and what it asks, with another persisted id: its document has the
  // name of a module that changed, a fragment it spreads (`List_todo` is `admin_List_todo` now).
  // Said when a module it reads is one whose name changed here, or (from the compiler) one that
  // has namesakes.
  const moved = new Set<string>();
  for (const operation of operations) {
    if (operation.status !== 'renamed') continue;
    if (operation.renamed!.from !== operation.name) moved.add(fileOfPlace(operation.at));
    for (const part of operation.renamed!.parts ?? []) if (part.file) moved.add(part.file);
  }
  for (const operation of operations) {
    if (operation.status !== 'changed' || operation.changes.length || !operation.id) continue;
    // Not its own file: a module whose name changed renames its operations.
    const own = fileOfPlace(now.get(operation.name)!.at);
    const files = new Set(now.get(operation.name)!.fields.flatMap((field) => filesOf(field.provenance)).filter((file) => file !== own));
    const through = [...files].sort(compare).flatMap((file) => {
      const because = namesakes?.(file) ?? [];
      return moved.has(file) || because.length ? [{ file, ...(because.length ? { because } : {}) }] : [];
    });
    if (!through.length) continue;
    operation.status = 'renamed';
    operation.renamed = { from: operation.name, through };
  }
  const renamed = new Set([...renames.values()].map((operation) => operation.name));
  for (const operation of before.operations) {
    if (now.has(operation.name) || renamed.has(operation.name)) continue;
    operations.push({ name: operation.name, kind: operation.kind, at: operation.at, status: 'removed', changes: [{ kind: 'removed-operation', field: rootsOf(operation) }] });
  }
  const cost = (diff: OperationDiff) => Math.min(...diff.changes.map((change) => CHANGE_KINDS.indexOf(change.kind)), CHANGE_KINDS.length);
  operations.sort((a, b) => cost(a) - cost(b) || compare(a.name, b.name));
  return { operations };
}

/**
 * The operations that came by another name, by their new name: one that went, of the same
 * place (`src/actions.ts › toggle`) and kind, sending the same root fields; of several, the one
 * whose name ends as the new one's does the longest.
 */
function renamesOf(before: Snapshot, after: Snapshot, old: Map<string, SnapshotOperation>, now: Map<string, SnapshotOperation>): Map<string, SnapshotOperation> {
  // The operations that went, by place, kind and root fields: each operation is flattened once.
  const place = (operation: SnapshotOperation) => `${operation.at}\0${operation.kind}\0${rootsOf(operation)}`;
  const gone = new Map<string, SnapshotOperation[]>();
  for (const operation of before.operations) {
    if (now.has(operation.name)) continue;
    const key = place(operation);
    gone.set(key, [...(gone.get(key) ?? []), operation]);
  }
  const renames = new Map<string, SnapshotOperation>();
  const taken = new Set<SnapshotOperation>();
  const tail = (a: string, b: string) => {
    let length = 0;
    while (length < a.length && length < b.length && a[a.length - 1 - length] === b[b.length - 1 - length]) length++;
    return length;
  };
  for (const operation of after.operations) {
    if (old.has(operation.name)) continue;
    const candidates = (gone.get(place(operation)) ?? []).filter((each) => !taken.has(each));
    const from = candidates.sort((a, b) => tail(b.name, operation.name) - tail(a.name, operation.name) || compare(a.name, b.name))[0];
    if (!from) continue;
    taken.add(from);
    renames.set(operation.name, from);
  }
  return renames;
}

/** The labels of an operation's `<Later>` parts: in its fields' notes and its retry lines. */
function labelsOf(operation: SnapshotOperation): Set<string> {
  const labels = new Set((operation.retries ?? []).map(retryLabel));
  for (const field of operation.fields) for (const note of field.notes) if (note.startsWith(LATER_NOTE)) labels.add(note.slice(LATER_NOTE.length));
  return labels;
}

/**
 * The parts of an operation whose label changed with its module's name (`Live_Comments` is
 * `later_Live_Comments`): a label that went and one that came, one the other with directories in
 * front. The part's file is the one of the component its label ends with, of the places that read
 * its fields.
 */
function partRenames(before: SnapshotOperation, after: SnapshotOperation, namesakes?: (file: string) => string[]): PartRename[] {
  const was = labelsOf(before);
  const is = labelsOf(after);
  const gone = [...was].filter((label) => !is.has(label));
  if (!gone.length) return [];
  const retryOf = (operation: SnapshotOperation, label: string) => {
    const line = operation.retries?.find((each) => retryLabel(each) === label);
    return line && retriedAlone(line) ? retryNameOf(line) : undefined;
  };
  const out: PartRename[] = [];
  for (const to of [...is].filter((label) => !was.has(label)).sort(compare)) {
    const from = gone.filter((label) => movedName(label, to)).sort((a, b) => b.length - a.length || compare(a, b))[0];
    if (!from) continue;
    gone.splice(gone.indexOf(from), 1);
    const retry = { from: retryOf(before, from), to: retryOf(after, to) };
    let file: string | undefined;
    for (const flat of flatten(after).values()) {
      if (flat.part !== to) continue;
      for (const match of (flat.field.provenance ?? '').matchAll(/([^\s,`·]+\.[cm]?[jt]sx?) › ([\w$]+)/g)) {
        if (to === match[2] || to.endsWith(`_${match[2]}`)) file ??= match[1];
      }
    }
    const because = file ? namesakes?.(file) ?? [] : [];
    out.push({
      from,
      to,
      ...(retry.from && retry.to && retry.from !== retry.to ? { retry: { from: retry.from, to: retry.to } } : {}),
      ...(file ? { file } : {}),
      ...(because.length ? { because } : {}),
    });
  }
  return out;
}

/**
 * An operation with its renamed parts' labels set aside (`before`: the new labels in place of the
 * old ones), and no retry ids: what is left to compare once the names are.
 */
function relabeled(operation: SnapshotOperation, parts: readonly PartRename[], side: 'before' | 'after'): SnapshotOperation {
  const labels = new Map(side === 'before' ? parts.map((part) => [part.from, part.to]) : []);
  const retries = new Map(side === 'before' ? parts.flatMap((part) => (part.retry ? [[part.retry.from, part.retry.to] as const] : [])) : []);
  return {
    ...operation,
    fields: operation.fields.map((field) => ({
      ...field,
      notes: field.notes.map((note) => (note.startsWith(LATER_NOTE) && labels.has(note.slice(LATER_NOTE.length)) ? `${LATER_NOTE}${labels.get(note.slice(LATER_NOTE.length))}` : note)),
    })),
    ...(operation.retries
      ? {
          retries: operation.retries.map((line) => {
            const label = retryLabel(line);
            let out = line.replace(/ · id \w+$/, '');
            if (labels.has(label)) out = `<Later> ${labels.get(label)}:${out.slice(`<Later> ${label}:`.length)}`;
            const name = / (\S+)$/.exec(out)?.[1];
            return name && retries.has(name) ? `${out.slice(0, -name.length)}${retries.get(name)}` : out;
          }),
        }
      : {}),
  };
}

/** An operation's root fields, folded: what a new request asks for. */
function rootsOf(operation: SnapshotOperation): string {
  const flat = flatten(operation);
  return [...flat.values()].filter((each) => !each.parent).map((each) => folded(flat, each.key)).join(' ');
}

/** A field's condition: its directives, or the `when ...` note of one under a guarded fragment. */
const conditionOf = (field: SnapshotField) => directivesOf(field.text) || field.notes.find((note) => note.startsWith('when ')) || '';

/**
 * Whether a field of `flat` only repeats, in an inline fragment, what the set the fragment is in
 * selects in both snapshots (`node(id: $id) › ... on User › id` where `node(id: $id) › id` is
 * selected under the same condition): a field without a selection, or a fragment of only such
 * fields. The compiler writes it once, in the set; the same fields are asked for either way.
 */
function repeated(flat: Map<string, Flat>, other: Map<string, Flat>, key: string): boolean {
  const own = flat.get(key)!;
  if (own.bare.startsWith('... on ')) {
    const children = [...flat.values()].filter((each) => each.parent === key);
    return children.length > 0 && children.every((child) => repeated(flat, other, child.key));
  }
  if (own.field.open || !own.ancestors.at(-1)?.startsWith('... on ')) return false;
  const outer = [...own.ancestors.slice(0, -1), own.bare].join(' › ');
  return [flat, other].every((map) => {
    const there = map.get(outer);
    return !!there && !there.field.open && conditionOf(there.field) === conditionOf(own.field);
  });
}

function diffOperation(before: SnapshotOperation, after: SnapshotOperation, existed: (query: string) => boolean = () => true): Change[] {
  const old = flatten(before);
  const now = flatten(after);
  const changes: Change[] = [];
  let added = [...now.keys()].filter((key) => !old.has(key));
  let removed = [...old.keys()].filter((key) => !now.has(key));
  // Arguments changed: a field gone and one come under the same parent with the same name.
  // Their children are compared under the new place.
  const renamed = new Map<string, string>();
  for (const key of added) {
    const flat = now.get(key)!;
    if (added.includes(flat.parent) || renamed.has(flat.parent)) continue;
    const match = removed.find((other) => {
      const was = old.get(other)!;
      return was.parent === flat.parent && nameOf(was.bare) === nameOf(flat.bare) && !renamed.has(other) && ![...renamed.values()].includes(other);
    });
    if (match) {
      renamed.set(key, match);
      changes.push({ kind: 'arguments', before: old.get(match)!.bare, after: flat.bare, ...(flat.parent ? { path: flat.parent } : {}) });
    }
  }
  const moved = (key: string): string => {
    for (const [to, from] of renamed) if (key === from || key.startsWith(`${from} › `)) return to + key.slice(from.length);
    return key;
  };
  const oldMoved = new Map([...old].map(([key, flat]) => [moved(key), flat]));
  added = [...now.keys()].filter((key) => !oldMoved.has(key));
  removed = [...old.keys()].filter((key) => !now.has(moved(key)));

  for (const key of added) {
    const flat = now.get(key)!;
    // A field that came with its parent is told with it; one its set selects already is not asked for.
    if (added.includes(flat.parent) || repeated(now, old, key)) continue;
    const field = flat.field;
    const lists = perItem(field);
    // By line when the snapshot was just compiled (the working tree), else by place.
    const provenance = field.lines ?? field.provenance;
    const parts = provenance?.split(' · ') ?? [];
    const shared = parts.map((part) => /^for other queries \(([^)]+)\): (.*)$/.exec(part)).find(Boolean);
    const kind: ChangeKind = before.kind !== 'query' && field.notes.includes('for other queries')
      ? 'shared'
      : lists.length || field.notes.includes('list') ? 'list-field' : 'field';
    const from = parts.find((part) => part.startsWith('from '));
    changes.push({
      kind,
      field: folded(now, key),
      ...(flat.parent ? { path: flat.parent } : {}),
      ...(lists.length ? { perItemOf: lists } : {}),
      ...(flat.part ? { part: flat.part } : {}),
      ...(provenance && kind !== 'shared' ? { provenance } : {}),
      ...(kind === 'list-field' && lists.length && from && PICKED.test(from.replace(/`$/, '').replace(/^[^`]*`/, '')) ? { everyItem: LIST_ITEM_COST } : {}),
      ...(shared ? { because: `${shared[2]} read${shared[2]!.includes(',') ? '' : 's'} ${shared[1]} (mutationResults: 'shared')` } : {}),
    });
  }
  for (const key of removed) {
    const flat = old.get(key)!;
    if (removed.includes(flat.parent) || renamed.has(moved(key)) || repeated(old, now, key)) continue;
    changes.push({ kind: 'removed-field', field: folded(old, key), ...(flat.parent ? { path: flat.parent } : {}) });
  }
  // The same field, now always fetched, or now only when its condition holds.
  for (const [key, flat] of now) {
    const was = oldMoved.get(key);
    if (!was) continue;
    const wasWhen = directivesOf(was.field.text) || was.field.notes.find((note) => note.startsWith('when ')) || '';
    const isWhen = directivesOf(flat.field.text) || flat.field.notes.find((note) => note.startsWith('when ')) || '';
    if (wasWhen === isWhen) continue;
    const lists = perItem(flat.field);
    changes.push({
      kind: wasWhen && !isWhen ? 'unconditional' : 'conditional',
      field: flat.bare,
      ...(flat.parent ? { path: flat.parent } : {}),
      ...(lists.length ? { perItemOf: lists } : {}),
      before: wasWhen || 'always',
      after: isWhen || 'always',
      ...(flat.field.provenance ? { provenance: flat.field.lines ?? flat.field.provenance } : {}),
    });
  }
  // The same field, now in a part of the response (`<Later>`), or now with the first part: said
  // where it changed, not for each field under it that moved with it.
  for (const [key, flat] of now) {
    const was = oldMoved.get(key);
    if (!was || was.part === flat.part) continue;
    const parent = now.get(flat.parent);
    const wasParent = oldMoved.get(flat.parent);
    if (parent && wasParent && parent.part === flat.part && wasParent.part === was.part) continue;
    const lists = perItem(flat.field);
    changes.push({
      kind: flat.part ? 'later' : 'first-part',
      field: flat.bare,
      ...(flat.parent ? { path: flat.parent } : {}),
      ...(lists.length ? { perItemOf: lists } : {}),
      before: was.part ?? 'the first part',
      after: flat.part ?? 'the first part',
      ...(flat.part ? { part: flat.part } : {}),
      ...(flat.field.provenance ? { provenance: flat.field.lines ?? flat.field.provenance } : {}),
    });
  }
  // After a mutation: a query now asked again, or now patched.
  const outcome = (lines: readonly string[]) => new Map(lines.map((line) => {
    const index = line.indexOf(': ');
    return [line.slice(0, index), line.slice(index + 2)] as const;
  }));
  // How often a `startQuery(todo)` is asked: where its component is rendered changed.
  const askedBefore = (before.asked ?? []).join('; ');
  const askedAfter = (after.asked ?? []).join('; ');
  if (askedBefore !== askedAfter && askedAfter) changes.push({ kind: 'asked', asked: after.asked!, ...(askedBefore ? { before: askedBefore } : {}) });
  // What a `<Later>`'s retry sends changed: a part asked another way, or a retry operation that
  // came or went with its part (persisted with the query). A part that came or went and whose
  // retry asks the whole query sends nothing new: its `later` change says it.
  // One label can be at several places (a part rendered under two objects), each with its own
  // line: a label's lines are compared as a whole, and only the ones the other side lacks differ.
  const byLabel = (lines: readonly string[]) => {
    const out = new Map<string, string[]>();
    for (const line of lines) out.set(retryLabel(line), [...(out.get(retryLabel(line)) ?? []), line]);
    return out;
  };
  const retriesBefore = byLabel(before.retries ?? []);
  const retriesAfter = byLabel(after.retries ?? []);
  for (const [label, lines] of retriesAfter) {
    const was = [...(retriesBefore.get(label) ?? [])];
    const added = lines.filter((line) => {
      const at = was.indexOf(line);
      if (at >= 0) was.splice(at, 1);
      return at < 0;
    });
    for (const line of added) {
      const previous = was.shift() ?? retriesBefore.get(label)?.[0];
      if (!previous && !retriedAlone(line)) continue;
      changes.push({ kind: 'retry', retries: [line], ...(previous ? { before: previous } : {}) });
    }
    // A place of the label that went, whose part was retried alone: its retry operation went with it.
    for (const gone of was.filter(retriedAlone)) changes.push({ kind: 'retry', retries: [`<Later> ${label}: no part now`], before: gone });
  }
  for (const [label, lines] of retriesBefore) {
    const was = lines.find(retriedAlone);
    if (!retriesAfter.has(label) && was) changes.push({ kind: 'retry', retries: [`<Later> ${label}: no part now`], before: was });
  }
  const was = outcome(before.after);
  const is = outcome(after.after);
  // The fields a call's `patch` writes that queries read, before and after: `patch writes Ticket.commentCount`.
  const writes = (lines: ReadonlyMap<string, string>) => {
    const out = new Map<string, string[]>();
    for (const [query, line] of lines) {
      for (const match of line.matchAll(/patch writes ([\w.]+)/g)) out.set(match[1]!, [...(out.get(match[1]!) ?? []), query]);
    }
    return out;
  };
  const wrote = writes(was);
  const writing = writes(is);
  const told = new Set<string>();
  for (const [field, readers] of writing) {
    if (wrote.has(field)) continue;
    const asked = readers.filter((query) => !was.get(query)?.startsWith('asked again'));
    for (const query of readers) told.add(query);
    if (asked.length) changes.push({ kind: 'patch', field, query: asked.join(', ') });
  }
  for (const [field, readers] of wrote) {
    if (writing.has(field)) continue;
    // A reader asked by nothing else now (gone from the lines, patched, or left alone).
    const left = readers.filter((query) => !is.get(query)?.startsWith('asked again') && existed(query));
    for (const query of readers) told.add(query);
    if (left.length) changes.push({ kind: 'unpatch', field, query: left.join(', ') });
  }
  const asked = (line: string | undefined) => !!line?.startsWith('asked again');
  const reason = (line: string) => line.replace(/^(asked again|not asked again): /, '');
  for (const [query, now] of is) {
    const previous = was.get(query);
    if (previous === now || told.has(query)) continue;
    // A query the lines did not have after this mutation, though it was there: it was not asked.
    if (previous === undefined && !existed(query)) continue;
    const before = previous ?? 'not asked again';
    if (asked(now) && !asked(before)) changes.push({ kind: 'refetch', query, after: reason(now), before });
    else if (now === 'patched' && asked(before)) changes.push({ kind: 'patched', query, before: reason(before), after: now });
    else if (now.startsWith('not asked again') && asked(before)) changes.push({ kind: 'left-alone', query, before: reason(before), after: reason(now) });
  }
  changes.sort((a, b) => CHANGE_KINDS.indexOf(a.kind) - CHANGE_KINDS.indexOf(b.kind));
  return changes;
}

// ---------------------------------------------------------------------------------------
// Formats

export interface DiffBase {
  /** What the user named, or the default branch: `origin/main`. */
  ref: string;
  /** The commit the snapshot was read at. */
  commit: string;
  /** Whether it was the merge base with `ref`. */
  mergeBase: boolean;
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** The headline of a change, as one line. */
function headline(change: Change): string {
  switch (change.kind) {
    case 'new-operation':
      return `new request: ${change.field}${change.asked ? `, ${change.asked.join('; ')}` : ''}${change.retries ? `; ${change.retries.join('; ')}` : ''}`;
    case 'asked':
      return `~ ${change.asked!.join('; ')} now${change.before ? ` (was ${change.before})` : ''}`;
    case 'retry':
      return `~ ${change.retries!.join('; ')}${change.before ? ` (was: ${change.before.replace(/^<Later> \S+: /, '')})` : ''}`;
    case 'removed-operation':
      return `request removed: ${change.field}`;
    case 'list-field':
    case 'field':
      return `+ ${change.field}${change.perItemOf ? `   per item of ${change.perItemOf.join(' › ')}` : change.path ? `   in ${change.path}` : ''}${change.part ? `, later, in part ${change.part}` : ''}`;
    case 'shared':
      return `+ ${change.field}   in the response${change.because ? `: ${change.because}` : ''}`;
    case 'removed-field':
      return `- ${change.field}${change.path ? `   in ${change.path}` : ''}`;
    case 'arguments':
      return `~ ${change.before} → ${change.after}${change.path ? `   in ${change.path}` : ''}`;
    case 'unconditional':
      return `~ ${change.field} is fetched always now (was ${change.before})${change.perItemOf ? `, per item of ${change.perItemOf.join(' › ')}` : ''}`;
    case 'conditional':
      return `~ ${change.field} is fetched only ${change.after} now (was always)`;
    case 'later':
      return `~ ${change.field} now arrives later, in part ${change.after}${change.before === 'the first part' ? '' : ` (was in part ${change.before})`}${change.path ? `   in ${change.path}` : ''}`;
    case 'first-part':
      return `~ ${change.field} now comes with the first part (was later, in part ${change.before})${change.path ? `   in ${change.path}` : ''}`;
    case 'refetch':
      return `~ ${change.query} is asked again after it: ${change.after} (was ${change.before ?? 'patched'})`;
    case 'patch':
      return `~ this mutation now writes ${change.field} itself; ${change.query} ${change.query?.includes(', ') ? 'are' : 'is'} asked again after it`;
    case 'patched':
      return `~ ${change.query} is patched by it now (was asked again: ${change.before})`;
    case 'left-alone':
      return `~ ${change.query} is not asked again after it now: ${change.after} (was asked again: ${change.before})`;
    case 'unpatch':
      return `~ this mutation no longer writes ${change.field}; ${change.query} ${change.query?.includes(', ') ? 'are' : 'is'} not asked again for it`;
  }
}

/** What the change costs, in words: the terminal's form. */
export function formatDiff(diff: SnapshotDiff, base: DiffBase): string {
  const lines = [summaryLine(diff, base), ''];
  for (const operation of diff.operations) lines.push(...operationLines(operation), '');
  return `${lines.join('\n').trimEnd()}\n`;
}

function summaryLine(diff: SnapshotDiff, base: DiffBase): string {
  const against = `${base.ref}${base.mergeBase ? ` (merge base ${base.commit.slice(0, 9)})` : ` (${base.commit.slice(0, 9)})`}`;
  if (!diff.operations.length) return `tactiql diff against ${against}: no operation changes.`;
  const added = diff.operations.filter((operation) => operation.status === 'added').length;
  const removed = diff.operations.filter((operation) => operation.status === 'removed').length;
  const renamed = diff.operations.filter((operation) => operation.status === 'renamed').length;
  const changed = diff.operations.length - added - removed - renamed;
  const parts = [
    changed && plural(changed, 'operation') + ' changed',
    added && plural(added, 'new request'),
    removed && plural(removed, 'request') + ' removed',
    renamed && plural(renamed, 'operation') + ' renamed',
  ].filter(Boolean);
  return `tactiql diff against ${against}: ${parts.join(', ')}.`;
}

function operationLines(operation: OperationDiff): string[] {
  const lines = [`${operation.name}${operation.kind === 'query' ? '' : ` (${operation.kind})`}   ${operation.at}`];
  if (operation.renamed && operation.renamed.from !== operation.name) lines.push(`  ${renamedLine(operation.renamed)}`);
  for (const change of operation.changes) {
    lines.push(`  ${headline(change)}`);
    if (change.provenance) lines.push(`      ${change.provenance}`);
    if (change.everyItem) lines.push(`      why every item: ${change.everyItem}`);
  }
  for (const part of operation.renamed?.parts ?? []) lines.push(`  ${partLine(part)}`);
  if (operation.renamed?.through) lines.push(`  ${throughLine(operation.renamed.through)}`);
  const why = operation.changes.length
    ? ''
    : operation.renamed
      ? operation.renamed.from !== operation.name ? ' (the name is in the document)' : ' (the names are in the document)'
      : ' (the same fields; the document changed: whitespace, order, a fragment, or a field it wrote twice)';
  if (operation.id) lines.push(`  persisted id  ${operation.id.before} → ${operation.id.after}${why}`);
  return lines;
}

/** `renamed: was X; its module's name took a directory, since src/admin/List.tsx has the same file name`. */
function renamedLine(renamed: NonNullable<OperationDiff['renamed']>): string {
  const because = renamed.because?.length
    ? `, since ${renamed.because.join(', ')} ${renamed.because.length === 1 ? 'has' : 'have'} the same file name`
    : ', since another module has the same file name';
  return `renamed: was ${renamed.from}; its module's name took a directory${because}`;
}

/** `took a directory, since src/live/Live.tsx has the same file name`; without the namesakes, it may have given one back. */
const tookLine = (because: readonly string[] | undefined) => because?.length
  ? `took a directory, since ${because.join(', ')} ${because.length === 1 ? 'has' : 'have'} the same file name`
  : 'took a directory or gave it back';

/** `renamed: <Later> Live_Comments is now later_Live_Comments, its retry ... now ...; the module of src/later/Live.tsx took a directory, since ...`. */
function partLine(part: PartRename): string {
  const module = part.file ? `the module of ${part.file}` : "its component's module";
  return `renamed: <Later> ${part.from} is now ${part.to}${part.retry ? `, its retry ${part.retry.from} now ${part.retry.to}` : ''}; ` +
    `${module} ${tookLine(part.because)}`;
}

/** `renamed: kept its name; the module of src/parts/Item.tsx, whose fragment it spreads, took a directory, since ...`. */
function throughLine(through: NonNullable<NonNullable<OperationDiff['renamed']>['through']>): string {
  return `renamed: kept its name; ${through.map((each) => `the module of ${each.file}, whose fragment it spreads, ${tookLine(each.because)}`).join('; ')}`;
}

/** A pull request comment: a summary line per operation, details folded. */
export function formatDiffMarkdown(diff: SnapshotDiff, base: DiffBase): string {
  const lines = [`**${summaryLine(diff, base).replace(': ', '**: ')}`];
  if (!diff.operations.length) return `${lines.join('\n')}\n`;
  lines.push('');
  for (const operation of diff.operations) {
    const first = operation.changes[0];
    const more = operation.changes.length > 1 ? ` (and ${plural(operation.changes.length - 1, 'more change')})` : '';
    const lead = operation.renamed
      ? operation.renamed.from !== operation.name ? `renamed from ${operation.renamed.from}` : 'persisted id changed with renamed modules'
      : first ? headline(first) : 'persisted id changed';
    const summary = `<code>${escapeHtml(operation.name)}</code>: ${escapeHtml(lead)}${operation.renamed && first ? ` (and ${plural(operation.changes.length, 'change')})` : more}`;
    lines.push('<details>', `<summary>${summary}</summary>`, '', '```text', ...operationLines(operation), '```', '</details>', '');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The diff as `tactiql diff --json` prints it (inside the CLI's envelope): stable, documented in
 * the guide. `counts`: changes by kind, every kind present.
 */
export function diffJson(diff: SnapshotDiff, base: DiffBase): { base: DiffBase; operations: OperationDiff[]; counts: Record<ChangeKind, number> } {
  const counts = Object.fromEntries(CHANGE_KINDS.map((kind) => [kind, 0])) as Record<ChangeKind, number>;
  for (const operation of diff.operations) for (const change of operation.changes) counts[change.kind]++;
  return { base, operations: diff.operations, counts };
}

/** The changes of these kinds: what `--fail-on` fails on. */
export function changesOfKinds(diff: SnapshotDiff, kinds: readonly string[]): Change[] {
  return diff.operations.flatMap((operation) => operation.changes).filter((change) => kinds.includes(change.kind));
}
