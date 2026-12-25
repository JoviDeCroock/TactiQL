/**
 * The operations snapshot's file format: its header, what a parsed one holds, the notes of a field, and the text written
 * (`renderSnapshot`) and read back (`parseSnapshot`). The format itself is shown in ../snapshot.ts.
 */
import { type FieldNode as GraphQLFieldNode, type OperationDefinitionNode, parse } from 'graphql';
import { printInline } from '../../shared/print.ts';
import { readSourceText } from '../../shared/source-text.ts';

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

export const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** A field's note where a part of the response (`<Later>`, `@defer`) starts, and where the first part comes back inside one. */
export const LATER_NOTE = 'later, in part ';
export const FIRST_PART_NOTE = 'with the first part';
/**
 * A field's note when the schema deprecates it, `deprecated`, or, on an interface or union whose own field is not,
 * the types that do: `deprecated on Todo`. `tactiql diff` says a request that adds one, and a field that now has one.
 */
export const DEPRECATED_NOTE = 'deprecated';
export const isDeprecatedNote = (note: string) => note === DEPRECATED_NOTE || note.startsWith(`${DEPRECATED_NOTE} on `);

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
  } catch {
    // Not a field's arguments: an operation's variables, or neither.
  }
  try {
    const operation = parse(`query Q${span} { f }`).definitions[0] as OperationDefinitionNode;
    return `(${operation.variableDefinitions!.map(printInline).join(', ')})`;
  } catch {
    // Neither: as it is written, on one line.
  }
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
