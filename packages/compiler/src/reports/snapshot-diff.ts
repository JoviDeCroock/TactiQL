/**
 * `tactiql diff`: the change between two operations snapshots, in words (`diffSnapshots`),
 * the forms it is printed in (text, Markdown, JSON), and what TACTIQL1340 and a build say
 * of a snapshot that is stale or whose names changed (`snapshotDiagnostic`, `renamedNote`).
 * The snapshot's own format and `parseSnapshot` are in snapshot/format.ts, which imports nothing from here.
 */
import { configFileOf, type ResolvedConfig } from '../project/config.ts';
import { codes, type Diagnostic } from '../diagnostics/diagnostics.ts';
import type { SnapshotState } from './snapshot.ts';
import { compare, DEPRECATED_NOTE, fileOfPlace, filesOf, FIRST_PART_NOTE, indexOutside, isDeprecatedNote, LATER_NOTE, LIST_ITEM_COST, movedName, parseSnapshot, PICKED, retriedAlone, retryLabel, retryNameOf, splitOutside, type Snapshot, type SnapshotField, type SnapshotOperation } from './snapshot/format.ts';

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
  'deprecated',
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
  /** A list of objects that came: up to how many items its limit argument asks (`up to 50`, `up to $limit`, `unbounded`). */
  limit?: string;
  /** A field that came under two or more numbered lists: for how many objects at most (their product). */
  atMost?: number;
  /**
   * `new-operation`, and a field that came with lists inside it: each of those lists of objects with its bound, as the
   * snapshot notes it (`comments(first: 5): up to 5 · at most 250`).
   */
  lists?: string[];
  /** `arguments` of a list or a connection: how its bound changed (`up to 50 → 500 · at most 250 → 2500`, `up to 50 → unbounded`). */
  cost?: string;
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
  /**
   * A field that came, and `new-operation`: the fields in it the schema deprecates, by name, its own first (`title`,
   * `author { login }`'s `login`, `label on Todo` for an interface's field deprecated on the types named).
   */
  deprecated?: string[];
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
/** The fields the schema deprecates in the one at `key` and what it selects, its own first: `title`, `label on Todo` (see `isDeprecatedNote`). */
function deprecatedIn(flat: Map<string, Flat>, key: string): string[] {
  const own = flat.get(key)!;
  const children = [...flat.values()].filter((each) => each.parent === key);
  const note = own.field.notes.find(isDeprecatedNote);
  return [...(note ? [`${own.bare}${note.slice(DEPRECATED_NOTE.length)}`] : []), ...children.flatMap((child) => deprecatedIn(flat, child.key))];
}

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

/** A list of objects' bound note (`up to 50`, `up to $limit`, `unbounded`), see snapshot.ts. */
const limitOf = (field: SnapshotField): string | undefined => field.notes.find((note) => note.startsWith('up to ') || note === 'unbounded');
/** A field's `at most N` note, as a number. */
const atMostOf = (field: SnapshotField): number | undefined => {
  const note = field.notes.find((each) => each.startsWith('at most '));
  return note === undefined ? undefined : Number(note.slice('at most '.length));
};

/** The lists of objects at or under a field (all of an operation's for none), each with its bound: `comments(first: 5): up to 5 · at most 250`. */
function listsUnder(flat: Map<string, Flat>, key?: string): string[] {
  return [...flat.values()].flatMap((each) => {
    if (key !== undefined && each.key !== key && !each.key.startsWith(`${key} › `)) return [];
    const limit = limitOf(each.field);
    if (!limit) return [];
    const atMost = atMostOf(each.field);
    return [`${each.bare}: ${limit}${atMost === undefined ? '' : ` · at most ${atMost}`}`];
  });
}

/**
 * How a field's bound changed with its arguments: its own (a list's, or for a connection the `edges` or `nodes` it holds),
 * and the largest `at most` at or under it when both sides have one. Undefined when neither changed.
 */
function costChange(before: Map<string, Flat>, was: string, after: Map<string, Flat>, is: string): string | undefined {
  const own = (flat: Map<string, Flat>, key: string) => {
    const field = flat.get(key)!;
    if (field.field.notes.includes('list')) return limitOf(field.field);
    const held = [...flat.values()].find((each) => each.parent === key && each.bare === nameOf(each.bare) && limitOf(each.field));
    return held && limitOf(held.field);
  };
  const deepest = (flat: Map<string, Flat>, key: string) => {
    const found = [...flat.values()].filter((each) => each.key === key || each.key.startsWith(`${key} › `)).map((each) => atMostOf(each.field)).filter((each) => each !== undefined);
    return found.length ? Math.max(...found) : undefined;
  };
  const parts: string[] = [];
  const [ownBefore, ownAfter] = [own(before, was), own(after, is)];
  if (ownBefore !== ownAfter && (ownBefore || ownAfter)) {
    const numbers = /^up to \d+$/.test(ownBefore ?? '') && /^up to \d+$/.test(ownAfter ?? '');
    parts.push(numbers ? `${ownBefore} → ${ownAfter!.slice('up to '.length)}` : `${ownBefore ?? 'not a list'} → ${ownAfter ?? 'not a list'}`);
  }
  const [mostBefore, mostAfter] = [deepest(before, was), deepest(after, is)];
  if (mostBefore !== undefined && mostAfter !== undefined && mostBefore !== mostAfter) parts.push(`at most ${mostBefore} → ${mostAfter}`);
  return parts.length ? parts.join(' · ') : undefined;
}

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
      const flat = flatten(operation);
      const lists = listsUnder(flat);
      const deprecated = [...flat.values()].filter((each) => !each.parent).flatMap((each) => deprecatedIn(flat, each.key));
      operations.push({ name: operation.name, kind: operation.kind, at: operation.line ?? operation.at, status: 'added', changes: [{ kind: 'new-operation', field: rootsOf(operation), ...(lists.length ? { lists } : {}), ...(operation.asked?.length ? { asked: operation.asked } : {}), ...(alone.length ? { retries: alone } : {}), ...(deprecated.length ? { deprecated } : {}) }] });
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
      const cost = costChange(old, match, now, key);
      changes.push({ kind: 'arguments', before: old.get(match)!.bare, after: flat.bare, ...(flat.parent ? { path: flat.parent } : {}), ...(cost ? { cost } : {}) });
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
    const limit = limitOf(field);
    const atMost = atMostOf(field);
    const inside = listsUnder(now, key).slice(limit ? 1 : 0);
    const deprecated = deprecatedIn(now, key);
    changes.push({
      kind,
      field: folded(now, key),
      ...(flat.parent ? { path: flat.parent } : {}),
      ...(limit ? { limit } : {}),
      ...(lists.length ? { perItemOf: lists } : {}),
      ...(atMost !== undefined ? { atMost } : {}),
      ...(inside.length ? { lists: inside } : {}),
      ...(flat.part ? { part: flat.part } : {}),
      ...(provenance && kind !== 'shared' ? { provenance } : {}),
      ...(kind === 'list-field' && lists.length && from && PICKED.test(from.replace(/`$/, '').replace(/^[^`]*`/, '')) ? { everyItem: LIST_ITEM_COST } : {}),
      ...(shared ? { because: `${shared[2]} read${shared[2]!.includes(',') ? '' : 's'} ${shared[1]} (${before.kind}Results: 'shared'${before.kind === 'mutation' ? ", or its list's stableUnder" : ''})` } : {}),
      ...(deprecated.length ? { deprecated } : {}),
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
  // The same field, which the schema deprecates now (or on more of the types an interface's field is of).
  for (const [key, flat] of now) {
    const was = oldMoved.get(key);
    const note = flat.field.notes.find(isDeprecatedNote);
    const had = was?.field.notes.find(isDeprecatedNote);
    // `deprecated on Todo` that was `deprecated`: the interface's own field is not any more, which is no new deprecation.
    if (!was || !note || note === had || had === DEPRECATED_NOTE) continue;
    changes.push({
      kind: 'deprecated',
      field: flat.bare,
      after: note,
      ...(flat.parent ? { path: flat.parent } : {}),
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

/**
 * ` (deprecated)` after a field that came alone and the schema deprecates (` (deprecated on Todo)`); after one that came
 * with what it selects, the fields deprecated in it: ` (deprecated: login)`.
 */
const deprecatedNote = (change: Change) => {
  const [only, ...more] = change.deprecated ?? [];
  if (only === undefined) return '';
  if (!more.length && (only === change.field || only.startsWith(`${change.field} on `))) return ` (deprecated${only.slice(change.field!.length)})`;
  return ` (deprecated: ${change.deprecated!.join(', ')})`;
};

/** The headline of a change, as one line. */
function headline(change: Change): string {
  switch (change.kind) {
    case 'new-operation':
      return `new request: ${change.field}${deprecatedNote(change)}${change.asked ? `, ${change.asked.join('; ')}` : ''}${change.retries ? `; ${change.retries.join('; ')}` : ''}`;
    case 'asked':
      return `~ ${change.asked!.join('; ')} now${change.before ? ` (was ${change.before})` : ''}`;
    case 'retry':
      return `~ ${change.retries!.join('; ')}${change.before ? ` (was: ${change.before.replace(/^<Later> \S+: /, '')})` : ''}`;
    case 'removed-operation':
      return `request removed: ${change.field}`;
    case 'list-field':
    case 'field': {
      // As the snapshot notes it: `up to 5 · per item of todos(limit: 50) · at most 250`.
      const notes = [change.limit, change.perItemOf && `per item of ${change.perItemOf.join(' › ')}`, change.atMost !== undefined && `at most ${change.atMost}`].filter(Boolean);
      const where = change.path && !change.perItemOf ? `in ${change.path}` : '';
      return `+ ${change.field}${deprecatedNote(change)}${notes.length || where ? `   ${[...notes, ...(where ? [where] : [])].join(' · ')}` : ''}${change.part ? `, later, in part ${change.part}` : ''}`;
    }
    case 'shared':
      return `+ ${change.field}${deprecatedNote(change)}   in the response${change.because ? `: ${change.because}` : ''}`;
    case 'removed-field':
      return `- ${change.field}${change.path ? `   in ${change.path}` : ''}`;
    case 'arguments':
      return `~ ${change.before} → ${change.after}${change.path ? `   in ${change.path}` : ''}${change.cost ? `   ${change.cost}` : ''}`;
    case 'unconditional':
      return `~ ${change.field} is fetched always now (was ${change.before})${change.perItemOf ? `, per item of ${change.perItemOf.join(' › ')}` : ''}`;
    case 'conditional':
      return `~ ${change.field} is fetched only ${change.after} now (was ${change.before})`;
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
    case 'deprecated':
      return `~ now ${change.after}: ${change.field}${change.path ? `   in ${change.path}` : ''}`;
    case 'unpatch':
      return `~ this mutation no longer writes ${change.field}; ${change.query} ${change.query?.includes(', ') ? 'are' : 'is'} not asked again for it`;
  }
}

/** What the change costs, in words: the terminal's form. */
export function formatDiff(diff: SnapshotDiff, base: DiffBase, files?: readonly string[]): string {
  const lines = [summaryLine(diff, base, files), ''];
  for (const operation of diff.operations) lines.push(...operationLines(operation), '');
  return `${lines.join('\n').trimEnd()}\n`;
}

/** `tactiql diff against origin/main (merge base 1a2b3c4d5)[ for src/TodoItem.tsx]: 2 operations changed.` */
function summaryLine(diff: SnapshotDiff, base: DiffBase, files?: readonly string[]): string {
  const against = `${base.ref}${base.mergeBase ? ` (merge base ${base.commit.slice(0, 9)})` : ` (${base.commit.slice(0, 9)})`}${files?.length ? ` for ${files.join(', ')}` : ''}`;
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

/** An operation's lines in `tactiql diff`: its name and place, then each change with its details (what `formatDiff` prints). */
export function operationLines(operation: OperationDiff): string[] {
  const lines = [`${operation.name}${operation.kind === 'query' ? '' : ` (${operation.kind})`}   ${operation.at}`];
  if (operation.renamed && operation.renamed.from !== operation.name) lines.push(`  ${renamedLine(operation.renamed)}`);
  for (const change of operation.changes) {
    lines.push(`  ${headline(change)}`);
    for (const list of change.lists ?? []) lines.push(`      list ${list}`);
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
export function formatDiffMarkdown(diff: SnapshotDiff, base: DiffBase, files?: readonly string[]): string {
  const lines = [`**${summaryLine(diff, base, files).replace(': ', '**: ')}`];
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

// ---------------------------------------------------------------------------------------
// What a stale or renamed snapshot is told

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
