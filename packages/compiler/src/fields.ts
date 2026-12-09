/**
 * `nogql print --fields`: why each field of an operation's document is there. One row per
 * field the document selects, by its response path from the operation's data (the
 * `operation`/`path`/`when` of `why --brief` rows, so the two join), with every reason the
 * compiler selected it for:
 *
 * - `read`: code reads it (`why` at the read's line), with the function it is in and a guard
 *   around it the query could not compute where it starts (`ignoredGuard`);
 * - `structural`: data is handed to a structural type (`{ name: string }`) that names it;
 * - `call`: the root field of a mutation or subscription, which the call sends (`mutation.addTodo(...)`);
 * - `key`: a key field of its type (`keyFields`), printed on every object so caches find it;
 * - `typename`: `__typename`, printed on every object below the root;
 * - `cache`: a mutation's payload leads to an object a cache can update (`forTheCache`);
 * - `otherQueries`: other queries show it on that type (`mutationResults: 'shared'`);
 * - `feed`: the first page of a nested feed, sent with its parent (`first page of ...`);
 * - `entity`: how a feed's pages query finds its entity again (`node(id:)`, the key fields);
 * - `optimistic`: an optimistic value or a list insert writes it.
 * - `siteKey`: its response key is one a JSX site has of its own, because another site (or the
 *   component itself) reads the same field on that object with other arguments.
 *
 * Everything but `read`, `structural`, `key` and `typename` is what linking and analysis
 * note on the field (`FieldNode.note`): `BECAUSE_NOTES` maps each note to its kind, and a
 * note it does not know is an error, so a new way of adding a field gets a kind.
 */
import { getNamedType, Kind, parse, type DocumentNode, type FieldNode, type FragmentDefinitionNode, type SelectionSetNode } from 'graphql';
import type { Compiler, LinkedOperation } from './compiler.ts';
import { conditionsAt, formatConditions, structuralSites, whyFile, type WhyOptions } from './why.ts';

export const BECAUSE_KINDS = ['read', 'structural', 'call', 'key', 'typename', 'cache', 'otherQueries', 'feed', 'entity', 'optimistic', 'siteKey'] as const;
export type BecauseKind = (typeof BECAUSE_KINDS)[number];

/** The notes linking and analysis put on a field they add (`FieldNode.note`), as kinds; `$` is a name. */
export const BECAUSE_NOTES: readonly { note: RegExp; kind: BecauseKind }[] = [
  { note: /^selected for the cache$/, kind: 'cache' },
  { note: /^for other queries$/, kind: 'otherQueries' },
  { note: /^first page of (\w+)$/, kind: 'feed' },
  { note: /^how (\w+) finds its entity$/, kind: 'entity' },
  { note: /^in an optimistic value$/, kind: 'optimistic' },
  { note: /^own key of the site at (\S+?)(?=:? |$)/, kind: 'siteKey' },
];

export interface IgnoredGuard {
  text: string;
  file: string;
  line: number;
  column: number;
  /** Why the query cannot compute it where it starts: `local state`, `query data`, `a call`, ... */
  why: string;
}

/** A read of the field, or data handed to a structural type that names it: where, and through which fragments. */
export interface ReadBecause {
  kind: 'read' | 'structural';
  file: string;
  line: number;
  column: number;
  text: string;
  function?: string;
  via: string[];
  ignoredGuard?: IgnoredGuard;
}

export type FieldBecause =
  | ReadBecause
  | { kind: 'feed'; feed: string }
  | { kind: 'entity'; feed: string }
  /** The site's own key: a JSX site reading another value of a fragment argument on the same object. */
  | { kind: 'siteKey'; site: string }
  | { kind: Exclude<BecauseKind, 'read' | 'structural' | 'feed' | 'entity' | 'siteKey'> };

export interface FieldRow {
  /** Response keys from the operation's data to the field. */
  path: string;
  /** The type it is selected on. */
  on: string;
  field: string;
  /** When the operation fetches it, as `why --brief` says it; absent when always. */
  when?: string;
  because: FieldBecause[];
}

/** Which branch of its guard a read is in (`done ? <s>{todo.text}</s> : todo.text` reads it in both). */
const branchOf = new WeakMap<IgnoredGuard, boolean>();

/** The reads of every module, by the operation and response path they land at. */
export type ReadIndex = Map<string, Map<string, FieldBecause[]>>;

/**
 * Every read of the project (`why` of each module), indexed for `operationFields`; of the
 * modules given, for some operations: their own and those of the fragments they include
 * (see `fieldModules`), where every read that lands in them is. With `options.operations`,
 * what lands in those operations only (every operation of their names, for the same index).
 */
export function readIndex(compiler: Compiler, files: readonly string[] = compiler.sourceFiles(), options: WhyOptions = {}): ReadIndex {
  const index: ReadIndex = new Map();
  for (const file of new Set(files)) {
    const analysis = compiler.analyze(file);
    if (!analysis || analysis.file !== file) continue;
    for (const result of whyFile(compiler, file, options) ?? []) {
      if (result.kind !== 'read' && result.kind !== 'structural') continue;
      const context = result.read ? analysis.readContext(result.read.start) : { function: undefined, guards: [] };
      for (const inclusion of result.operations) {
        // A guard that is where a condition of the field comes from is kept (`@include`), whatever
        // the walk thought of it: the innermost one left is reported.
        const sources = inclusion.conditions.flat().flatMap((condition) => condition.sources).filter((source) => source.file === file);
        const dropped = context.guards.find((guard) => !sources.some((source) => source.start < guard.end && guard.start < source.end));
        let ignored: IgnoredGuard | undefined;
        if (dropped) {
          const at = analysis.diagnostic('error', '', dropped.start, dropped.end, '');
          ignored = { text: dropped.text, file, line: at.line, column: at.column, why: dropped.why };
          branchOf.set(ignored, dropped.positive);
        }
        const because: FieldBecause = {
          kind: result.kind,
          file,
          line: result.line,
          column: result.column,
          text: result.read?.text ?? '',
          ...(context.function ? { function: context.function } : {}),
          via: inclusion.via,
          ...(ignored ? { ignoredGuard: ignored } : {}),
        };
        record(index, inclusion.operation.name, inclusion.path, because);
      }
    }
    // What a structural type names is selected where the data is handed to it, read or not.
    for (const site of structuralSites(compiler, file, options)) {
      const context = analysis.readContext(site.line > 0 ? positionOf(analysis.sourceText, site.line, site.column) : 0);
      for (const inclusion of site.operations) {
        record(index, inclusion.operation.name, inclusion.path, {
          kind: 'structural',
          file,
          line: site.line,
          column: site.column,
          text: site.text,
          ...(context.function ? { function: context.function } : {}),
          via: inclusion.via,
        });
      }
    }
  }
  return index;
}

/** The modules whose reads can land in these operations: theirs, and those of the fragments they include or merge. */
export function fieldModules(operations: readonly LinkedOperation[]): string[] {
  return [...new Set(operations.flatMap((operation) => [operation.file, ...operation.fragments.map((fragment) => fragment.file)]))];
}

function record(index: ReadIndex, operation: string, at: readonly string[], because: FieldBecause): void {
  let paths = index.get(operation);
  if (!paths) index.set(operation, (paths = new Map()));
  const path = at.join('.');
  const list = paths.get(path) ?? [];
  if (!list.some((other) => same(other, because))) list.push(because);
  paths.set(path, list);
}

/** The offset of a 1-based line and column. */
function positionOf(text: string, line: number, column: number): number {
  let start = 0;
  for (let current = 1; current < line; current++) start = text.indexOf('\n', start) + 1;
  return start + column - 1;
}

const same = (a: FieldBecause, b: FieldBecause) => JSON.stringify(a) === JSON.stringify(b);

/** One occurrence of a field in a document: the row it belongs to, and where it is printed. */
interface Occurrence {
  path: string[];
  on: string;
  node: FieldNode;
}

/** Each field of an operation's document, by response path, through its fragments. */
function occurrences(document: DocumentNode, root: string, schema: Compiler['schema']): Occurrence[] {
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of document.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
  const operation = document.definitions.find((definition) => definition.kind === Kind.OPERATION_DEFINITION);
  const out: Occurrence[] = [];
  const walk = (set: SelectionSetNode, on: string, path: string[], spreads: readonly string[]) => {
    for (const selection of set.selections) {
      if (selection.kind === Kind.INLINE_FRAGMENT) {
        walk(selection.selectionSet, selection.typeCondition?.name.value ?? on, path, spreads);
      } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = fragments.get(selection.name.value);
        if (fragment && !spreads.includes(fragment.name.value)) walk(fragment.selectionSet, fragment.typeCondition.name.value, path, [...spreads, fragment.name.value]);
      } else {
        const key = selection.alias?.value ?? selection.name.value;
        const at = [...path, key];
        out.push({ path: at, on, node: selection });
        if (selection.selectionSet) {
          const type = schema.field(on, selection.name.value)?.type;
          walk(selection.selectionSet, type ? getNamedType(type).name : on, at, spreads);
        }
      }
    }
  };
  if (operation?.kind === Kind.OPERATION_DEFINITION) walk(operation.selectionSet, root, [], []);
  return out;
}

/** The note printed after a field of an annotated document (`  # selected for the cache`). */
function noteOf(lines: readonly string[], node: FieldNode): string | undefined {
  const line = node.selectionSet ? node.selectionSet.loc!.startToken.line : node.loc!.endToken.line;
  return /  # (.+)$/.exec(lines[line - 1] ?? '')?.[1];
}

/** The kind of a note linking or analysis put on a field (see `BECAUSE_NOTES`). */
export function becauseOfNote(note: string): FieldBecause {
  for (const { note: pattern, kind } of BECAUSE_NOTES) {
    const match = pattern.exec(note);
    if (!match) continue;
    if (kind === 'feed' || kind === 'entity') return { kind, feed: match[1]! };
    if (kind === 'siteKey') return { kind, site: match[1]! };
    return { kind } as FieldBecause;
  }
  throw new Error(`nogql: no kind for the note "${note}": add it to BECAUSE_NOTES (fields.ts).`);
}

export interface OperationFields {
  rows: FieldRow[];
  /** The document with a comment on every field no read selected, saying why it is there. */
  annotated: string;
  /** How many fields are fetched whatever the guard around their reads says. */
  ignoredGuards: number;
}

/** Why each field of an operation's document is there (see the module's comment). */
export function operationFields(compiler: Compiler, operation: LinkedOperation, reads: ReadIndex): OperationFields {
  // A feed read again by each parent's path has no document of its own: its routes' pages operations have the fields.
  if (operation.derived) return { rows: [], annotated: '', ignoredGuards: 0 };
  const { schema } = compiler;
  const root = { query: schema.queryType, mutation: schema.mutationType, subscription: schema.subscriptionType }[operation.kind] ?? operation.kind;
  const document = parse(operation.document);
  const found = occurrences(document, root, schema);
  // The notes, read off the annotated document: the same fields, in the same order.
  const notes = new Map<string, FieldBecause[]>();
  if (operation.annotated) {
    const lines = operation.annotated.split('\n');
    for (const occurrence of occurrences(parse(operation.annotated), root, schema)) {
      const note = noteOf(lines, occurrence.node);
      if (note === undefined) continue;
      const id = `${occurrence.path.join('.')}|${occurrence.on}|${occurrence.node.name.value}`;
      notes.set(id, [...(notes.get(id) ?? []), becauseOfNote(note)]);
    }
  }
  const byPath = reads.get(operation.name);
  const cache = new Map<string, DocumentNode | null>();
  const rows = new Map<string, { row: FieldRow; nodes: FieldNode[] }>();
  for (const { path, on, node } of found) {
    const field = node.name.value;
    const id = `${path.join('.')}|${on}|${field}`;
    const existing = rows.get(id);
    if (existing) {
      existing.nodes.push(node);
      continue;
    }
    const because: FieldBecause[] = [];
    const add = (entry: FieldBecause) => {
      if (!because.some((other) => same(other, entry))) because.push(entry);
    };
    for (const entry of byPath?.get(path.join(".")) ?? []) add({ ...entry }); // a copy: the index serves every operation
    if (path.length === 1 && operation.kind !== 'query') add({ kind: 'call' });
    if (field === '__typename') add({ kind: 'typename' });
    else if (path.length > 1 && compiler.keyFieldsOf(on).includes(field)) add({ kind: 'key' });
    for (const entry of notes.get(id) ?? []) add(entry);
    // A guard trimmed saves nothing when another read needs the field whatever it says.
    const readers = because.filter((entry) => entry.kind === 'read' || entry.kind === 'structural') as ReadBecause[];
    // Nor does one read in each branch of the same guard.
    const branches = new Map<string, Set<boolean | undefined>>();
    for (const { ignoredGuard: guard } of readers) {
      if (!guard) continue;
      const at = `${guard.file}:${guard.line}:${guard.column}`;
      branches.set(at, (branches.get(at) ?? new Set()).add(branchOf.get(guard)));
    }
    const both = [...branches.values()].some((seen) => seen.has(true) && seen.has(false));
    // Nor one the compiler selects anyway: a key, `__typename`, the call, for the cache, ...
    const anyway = because.some((entry) => entry.kind !== 'read' && entry.kind !== 'structural');
    if (both || anyway || readers.some((entry) => !entry.ignoredGuard)) for (const entry of readers) delete entry.ignoredGuard;
    const when = formatConditions(conditionsAt(operation.document, path, cache));
    rows.set(id, { row: { path: path.join('.'), on, field, ...(when ? { when } : {}), because }, nodes: [node] });
  }

  // Comments on what no read selected, on the lines they are printed on.
  const comments = new Map<number, Set<string>>();
  const readBy = new Set<FieldNode>();
  for (const { row, nodes } of rows.values()) {
    if (row.because.some((entry) => entry.kind === 'read' || entry.kind === 'structural')) for (const node of nodes) readBy.add(node);
  }
  for (const { row, nodes } of rows.values()) {
    for (const node of nodes) {
      if (readBy.has(node) || row.field === '__typename') continue;
      const line = node.selectionSet ? node.selectionSet.loc!.startToken.line : node.loc!.endToken.line;
      const labels = comments.get(line) ?? new Set<string>();
      for (const entry of row.because) {
        const label = labelOf(entry);
        if (label) labels.add(label);
      }
      comments.set(line, labels);
    }
  }
  const annotated = operation.document
    .split('\n')
    .map((text, index) => {
      const labels = comments.get(index + 1);
      return labels?.size ? `${text}  # ${[...labels].join(', ')}` : text;
    })
    .join('\n');
  const all = [...rows.values()].map(({ row }) => row);
  return { rows: all, annotated, ignoredGuards: all.filter((row) => row.because.some((entry) => (entry.kind === 'read' || entry.kind === 'structural') && !!entry.ignoredGuard)).length };
}

/** A field no read selected, as `nogql print` comments it. */
function labelOf(entry: FieldBecause): string | undefined {
  switch (entry.kind) {
    case 'call':
      return 'the call';
    case 'key':
      return 'key';
    case 'cache':
      return 'for the cache';
    case 'otherQueries':
      return 'for other queries';
    case 'feed':
      return `first page of ${entry.feed}`;
    case 'entity':
      return `how ${entry.feed} finds its entity`;
    case 'optimistic':
      return 'in an optimistic value';
    case 'siteKey':
      return `own key of the site at ${entry.site}`;
    default:
      return undefined;
  }
}

