/**
 * `tactiql print --fields`: why each field of an operation's document is there. One row per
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
 * - `optimistic`: an optimistic value or a list insert writes it; with `list`, a subscription's
 *   `insert` puts each event's object into that list, whose rows read it (`selected for ...`).
 * - `siteKey`: its response key is one a JSX site has of its own, because another site (or the
 *   component itself) reads the same field on that object with other arguments.
 *
 * Everything but `read`, `structural`, `key` and `typename` is what linking and analysis
 * note on the field (`FieldNode.note`): `BECAUSE_NOTES` maps each note to its kind, and a
 * note it does not know is an error, so a new way of adding a field gets a kind.
 */
import { relative } from 'node:path';
import { getNamedType, getNullableType, isListType, Kind, parse, visit, type DocumentNode, type FieldNode, type FragmentDefinitionNode, type SelectionSetNode } from 'graphql';
import { printInline } from '../shared/print.ts';
import { runSteps, type Steps } from '../shared/steps.ts';
import type { Compiler } from '../compiler/compiler.ts';
import type { LinkedOperation } from '../compiler/compiler-types.ts';
import { conditionsOf, implied } from '../link/later.ts';
import { conditionsAt, formatConditions } from './why-conditions.ts';
import { guardedAt, structuralSites, whyFile, type WhyDroppedGuard, type WhyGuarded, type WhyOptions } from './why.ts';

export const BECAUSE_KINDS = ['read', 'structural', 'call', 'key', 'typename', 'cache', 'otherQueries', 'feed', 'entity', 'optimistic', 'siteKey'] as const;
export type BecauseKind = (typeof BECAUSE_KINDS)[number];

/** The notes linking and analysis put on a field they add (`FieldNode.note`), as kinds; `$` is a name. */
export const BECAUSE_NOTES: readonly { note: RegExp; kind: BecauseKind }[] = [
  { note: /^selected for the cache$/, kind: 'cache' },
  { note: /^for other queries$/, kind: 'otherQueries' },
  { note: /^first page of (\w+)$/, kind: 'feed' },
  { note: /^how (\w+) finds its entity$/, kind: 'entity' },
  { note: /^in an optimistic value$/, kind: 'optimistic' },
  { note: /^selected for (?!the cache$)(.+)$/, kind: 'optimistic' },
  { note: /^own key of the site at (\S+?)(?=:? |$)/, kind: 'siteKey' },
];

export interface IgnoredGuard {
  text: string;
  file: string;
  line: number;
  column: number;
  /** Why the query cannot compute it where it starts: `local state`, `query data`, `a call`, ... */
  why: string;
  /** The place that spreads the fragment the read is in, when the guard is around it rather than the read (`<Details todo={todo} />`). */
  site?: { text: string; file: string; line: number; column: number; fragment: string };
  /** A fragment's prop: what its caller passes for it, and where (`todo.done`). */
  passed?: { text: string; file: string; line: number; column: number };
  /** The outermost list above it (`todos`): the field is fetched for every item of it. */
  list?: string;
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
  /** `list`: a subscription's `insert` puts each event's object into that list (as written), whose rows read the field. */
  | { kind: 'optimistic'; list?: string }
  | { kind: Exclude<BecauseKind, 'read' | 'structural' | 'feed' | 'entity' | 'siteKey' | 'optimistic'> };

export interface FieldRow {
  /** Response keys from the operation's data to the field. */
  path: string;
  /** The type it is selected on. */
  on: string;
  field: string;
  /** When the operation fetches it, as `why --brief` says it; absent when always. */
  when?: string;
  /**
   * The parts of the response it is selected in (`<Later>`, their `@defer` labels, sorted), when it
   * is selected only inside parts: it arrives with the first of them that comes. Absent when it
   * comes with the first part.
   */
  parts?: string[];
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
export function readIndex(compiler: Compiler, files: readonly string[] = compiler.readingModules(), options: WhyOptions = {}): ReadIndex {
  return runSteps(readIndexSteps(compiler, files, options));
}

/** `readIndex` in steps: one module's reads a step. */
export function* readIndexSteps(compiler: Compiler, files: readonly string[] = compiler.readingModules(), options: WhyOptions = {}): Steps<ReadIndex> {
  const index: ReadIndex = new Map();
  for (const file of new Set(files)) {
    yield;
    const analysis = compiler.analyze(file);
    if (!analysis || analysis.file !== file) continue;
    for (const result of whyFile(compiler, file, options) ?? []) {
      if (result.kind !== 'read' && result.kind !== 'structural') continue;
      const context = result.read ? analysis.readContext(result.read.start) : { function: undefined, guards: [] };
      for (const inclusion of result.operations) {
        // The innermost guard the operation drops: around the read, else around the last place on the way that spreads its fragment.
        const reads = inclusion.dropped?.filter((guard) => guard.around.spread === undefined) ?? [];
        const dropped = reads[0] ?? inclusion.dropped?.at(-1);
        const because: FieldBecause = {
          kind: result.kind,
          file,
          line: result.line,
          column: result.column,
          text: result.read?.text ?? '',
          ...(context.function ? { function: context.function } : {}),
          via: inclusion.via,
          ...(dropped ? { ignoredGuard: ignoredOf(dropped) } : {}),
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
          ...(inclusion.dropped?.length ? { ignoredGuard: ignoredOf(inclusion.dropped.at(-1)!) } : {}),
        });
      }
    }
  }
  return index;
}

/** A guard `why` says an operation drops, as a row has it. */
function ignoredOf(dropped: WhyDroppedGuard): IgnoredGuard {
  const ignored: IgnoredGuard = {
    text: dropped.text,
    file: dropped.file,
    line: dropped.line,
    column: dropped.column,
    why: dropped.why,
    ...(dropped.around.spread !== undefined ? { site: { text: dropped.around.text, file: dropped.around.file, line: dropped.around.line, column: dropped.around.column, fragment: dropped.around.spread } } : {}),
    ...(dropped.passed ? { passed: dropped.passed } : {}),
    ...(dropped.list ? { list: dropped.list } : {}),
  };
  branchOf.set(ignored, dropped.positive);
  return ignored;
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
export function positionOf(text: string, line: number, column: number): number {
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
  /** Inside a part of the response: the innermost `@defer` label on the way, and the fragment it is on. */
  part?: { label: string; fragment: string } | undefined;
  /** The `@include` and `@skip` conditions on the way (see `conditionsOf`). */
  conditions: readonly string[];
}

/** Each field of an operation's document, by response path, through its fragments. */
function occurrences(document: DocumentNode, root: string, schema: Compiler['schema']): Occurrence[] {
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of document.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
  const operation = document.definitions.find((definition) => definition.kind === Kind.OPERATION_DEFINITION);
  const out: Occurrence[] = [];
  const walk = (set: SelectionSetNode, on: string, path: string[], spreads: readonly string[], part: Occurrence['part'], conditions: readonly string[]) => {
    for (const selection of set.selections) {
      const here = [...conditions, ...conditionsOf(selection.directives)];
      if (selection.kind === Kind.INLINE_FRAGMENT) {
        walk(selection.selectionSet, selection.typeCondition?.name.value ?? on, path, spreads, part, here);
      } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = fragments.get(selection.name.value);
        const label = selection.directives?.find((directive) => directive.name.value === 'defer')?.arguments?.find((argument) => argument.name.value === 'label')?.value;
        const inner = label?.kind === Kind.STRING ? { label: label.value, fragment: selection.name.value } : part;
        if (fragment && !spreads.includes(fragment.name.value)) walk(fragment.selectionSet, fragment.typeCondition.name.value, path, [...spreads, fragment.name.value], inner, here);
      } else {
        const key = selection.alias?.value ?? selection.name.value;
        const at = [...path, key];
        out.push({ path: at, on, node: selection, part, conditions: here });
        if (selection.selectionSet) {
          const type = schema.field(on, selection.name.value)?.type;
          walk(selection.selectionSet, type ? getNamedType(type).name : on, at, spreads, part, here);
        }
      }
    }
  };
  if (operation?.kind === Kind.OPERATION_DEFINITION) walk(operation.selectionSet, root, [], [], undefined, []);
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
    if (kind === 'optimistic' && match[1] !== undefined) return { kind, list: match[1] };
    return { kind } as FieldBecause;
  }
  throw new Error(`tactiql: no kind for the note "${note}": add it to BECAUSE_NOTES (fields.ts).`);
}

export interface OperationFields {
  rows: FieldRow[];
  /** The document with a comment on every field no read selected, saying why it is there. */
  annotated: string;
  /** How many fields are fetched whatever the guard around their reads says. */
  ignoredGuards: number;
  /** Those guards, each with the paths of the fields it does not decide, in the order of the rows. */
  guards: { guard: IgnoredGuard; paths: string[] }[];
}

export interface QueryOpportunities {
  /** Direct roots with the same arguments and variable declarations. Values and lifetimes may differ. */
  sharedRoots: { field: string; operations: string[] }[];
  /** A shared definition selects this list for every reader. Names refer to its consumer fragments. */
  readerLists: { operation: string; path: string; field: string; readBy: string[]; otherReaders: string[] }[];
}

/** Advice only. Neither a shared field nor the same variable spelling proves two requests interchangeable. */
export function queryOpportunities(compiler: Compiler, operations: readonly LinkedOperation[], reads: ReadIndex): QueryOpportunities {
  const roots = new Map<string, { field: string; operations: Set<string> }>();
  const readerLists: QueryOpportunities['readerLists'] = [];
  const labelOf = (node: FieldNode) => node.name.value + (node.arguments?.length ? `(${node.arguments.map(printInline).join(', ')})` : '');
  for (const op of operations) {
    if (op.kind !== 'query' || op.test || op.derived || op.feed || op.pagedBy || op.parts?.length ||
        op.diagnostics.some(d => d.severity === 'error')) continue;
    const document = parse(op.document, { noLocation: true });
    const query = document.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION);
    if (!query || query.directives?.length) continue;
    for (const node of query.selectionSet.selections) {
      if (node.kind !== Kind.FIELD || node.directives?.length || node.name.value === '__typename') continue;
      const variables = new Set<string>();
      for (const argument of node.arguments ?? []) visit(argument, { Variable(v) { variables.add(v.name.value); } });
      const declarations = (query.variableDefinitions ?? []).filter(v => variables.has(v.variable.name.value)).map(printInline).sort();
      const field = labelOf(node);
      const key = JSON.stringify([field, declarations]);
      const group = roots.get(key) ?? { field, operations: new Set<string>() };
      group.operations.add(op.name);
      roots.set(key, group);
    }

    const index = reads.get(op.name);
    if (!index) continue;
    // A reader is a call site of the definition, by its consumer fragments: one per result the
    // call's data is read through, all at the call (`start`), and one that nothing reads (a result
    // the component does not destructure) is not a reader.
    const read = new Set<string>();
    for (const reasons of index.values()) for (const reason of reasons) if (reason.kind === 'read' || reason.kind === 'structural') read.add(reason.via[0] ?? '');
    const readers = new Map<string, string>();
    for (const fragment of op.fragments) {
      if (!fragment.merged || !read.has(fragment.name)) continue;
      const analysis = compiler.analyze(fragment.file);
      const ir = analysis?.fragments.get(fragment.name);
      if (analysis && ir && analysis.ownerOf(ir).definition) readers.set(fragment.name, `${fragment.file}:${ir.start}`);
    }
    if (new Set(readers.values()).size < 2) continue;
    // A deeply nested read belongs to the outermost definition reader on its path.
    // A list selected directly by the definition, or reached through ambiguous paths,
    // is not a cost we can attribute exclusively to some of its readers.
    const lists = new Map<string, string | undefined>();
    for (const { on, node, path, conditions } of occurrences(document, compiler.schema.queryType!, compiler.schema)) {
      const type = compiler.schema.field(on, node.name.value)?.type;
      if (!type || !isListType(getNullableType(type))) continue;
      const key = path.join('.');
      const field = `${on}.${labelOf(node)}`;
      const ambiguous = lists.has(key) && lists.get(key) !== field;
      lists.set(key, conditions.length || ambiguous ? undefined : field);
    }
    if (!lists.size) continue;
    // Index each read under its enclosing lists once, including a read of the list itself.
    const byList = new Map<string, Set<string>>();
    for (const [place, reasons] of index) {
      for (let path = place; path; path = path.slice(0, Math.max(0, path.lastIndexOf('.')))) {
        if (!lists.get(path)) continue;
        const owners = byList.get(path) ?? new Set<string>();
        for (const reason of reasons) {
          if (reason.kind === 'read' || reason.kind === 'structural') owners.add(reason.via[0] ?? '');
        }
        byList.set(path, owners);
      }
    }
    for (const [path, owners] of byList) {
      const field = lists.get(path)!;
      if (!index.has(path)) continue;
      if (!owners.size || [...owners].some(name => !readers.has(name))) continue;
      const sites = new Set([...owners].map(name => readers.get(name)));
      const otherReaders = [...readers.keys()].filter(name => !sites.has(readers.get(name))).sort();
      if (otherReaders.length) readerLists.push({ operation: op.name, path, field, readBy: [...owners].sort(), otherReaders });
    }
  }
  const sharedRoots = [...roots.values()].filter(group => group.operations.size > 1)
    .map(({ field, operations }) => ({ field, operations: [...operations].sort() }));
  readerLists.sort((a, b) => {
    const left = `${a.operation}.${a.path}`;
    const right = `${b.operation}.${b.path}`;
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return { sharedRoots, readerLists };
}

/** Why each field of an operation's document is there (see the module's comment). */
export function operationFields(compiler: Compiler, operation: LinkedOperation, reads: ReadIndex): OperationFields {
  // A feed read again by each parent's path has no document of its own: its routes' pages operations have the fields.
  if (operation.derived) return { rows: [], annotated: '', ignoredGuards: 0, guards: [] };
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
  // Inside a part (`<Later>`): each occurrence there, and the conditions of each outside every part.
  const inParts = new Map<string, Occurrence[]>();
  const outside = new Map<string, (readonly string[])[]>();
  // An occurrence in a part comes with the first part when the field is selected outside whenever the part selects it.
  const atOnce = (id: string, occurrence: Occurrence) => !!outside.get(id)?.some((conditions) => implied(conditions, occurrence.conditions));
  for (const occurrence of found) {
    const { path, on, node, part } = occurrence;
    const field = node.name.value;
    const id = `${path.join('.')}|${on}|${field}`;
    if (part) inParts.set(id, [...(inParts.get(id) ?? []), occurrence]);
    else outside.set(id, [...(outside.get(id) ?? []), occurrence.conditions]);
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

  // A field of a part arrives with it, unless it is selected outside every part too whenever a part selects it.
  for (const [id, occurrences] of inParts) {
    const row = rows.get(id)?.row;
    const later = occurrences.filter((occurrence) => !atOnce(id, occurrence));
    if (row && later.length) row.parts = [...new Set(later.map((occurrence) => occurrence.part!.label))].sort();
  }
  // Comments on what no read selected, on the lines they are printed on.
  const comments = new Map<number, Set<string>>();
  // A field of a part that comes with the first part (read outside <Later> too, not a key field): where.
  for (const [id, occurrences] of inParts) {
    const row = rows.get(id)?.row;
    if (!row || row.parts || row.field === '__typename' || row.because.some((entry) => entry.kind === 'key')) continue;
    for (const { node, part } of occurrences) {
      const base = part!.fragment.replace(/_[0-9a-f]{8}$/, '');
      const outside = row.because.find((entry): entry is ReadBecause =>
        (entry.kind === 'read' || entry.kind === 'structural') && !entry.via.some((name) => name === base || name === part!.fragment));
      const line = node.selectionSet ? node.selectionSet.loc!.startToken.line : node.loc!.endToken.line;
      const labels = comments.get(line) ?? new Set<string>();
      labels.add(`with the first part: also read ${outside ? `at ${relative(compiler.config.root, outside.file)}:${outside.line}` : 'outside <Later>'}`);
      comments.set(line, labels);
    }
  }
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
  const guards = new Map<string, { guard: IgnoredGuard; paths: string[] }>();
  for (const row of all) {
    for (const entry of row.because) {
      if ((entry.kind !== 'read' && entry.kind !== 'structural') || !entry.ignoredGuard) continue;
      const guard = entry.ignoredGuard;
      const at = `${guard.file}:${guard.line}:${guard.column}`;
      const group = guards.get(at) ?? guards.set(at, { guard, paths: [] }).get(at)!;
      if (!group.paths.includes(row.path)) group.paths.push(row.path);
    }
  }
  return {
    rows: all,
    annotated,
    ignoredGuards: all.filter((row) => row.because.some((entry) => (entry.kind === 'read' || entry.kind === 'structural') && !!entry.ignoredGuard)).length,
    guards: [...guards.values()],
  };
}

/** A field no read selected, as `tactiql print` comments it. */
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
      return entry.list === undefined ? 'in an optimistic value' : `selected for ${entry.list}`;
    case 'siteKey':
      return `own key of the site at ${entry.site}`;
    default:
      return undefined;
  }
}


/**
 * `guardedAt` as `print --fields` counts it: only the fields the guard decides nothing
 * about that would otherwise not be fetched (not a key, not one another read or the cache
 * needs anyway, not one read in both of its branches).
 */
export function guardedFields(compiler: Compiler, file: string, line: number, column?: number): WhyGuarded[] {
  const guarded = guardedAt(compiler, file, line, column);
  if (!guarded.length) return guarded;
  const operations = compiler.check().operations.filter((operation) => guarded.some((entry) => entry.operation === operation.name));
  const index = readIndex(compiler, fieldModules(operations), { operations });
  const out: WhyGuarded[] = [];
  for (const entry of guarded) {
    const operation = operations.find((each) => each.name === entry.operation);
    if (!operation) continue;
    const rows = operationFields(compiler, operation, index).rows;
    const decided = new Set(rows
      .filter((row) => row.because.some((because) => (because.kind === 'read' || because.kind === 'structural') && because.ignoredGuard?.file === entry.guard.file &&
        because.ignoredGuard.line === entry.guard.line && because.ignoredGuard.column === entry.guard.column))
      .map((row) => row.path));
    const fields = entry.fields.filter((field) => decided.has(field.path));
    if (fields.length) out.push({ ...entry, fields });
  }
  return out;
}
