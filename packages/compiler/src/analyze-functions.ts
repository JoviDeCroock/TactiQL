/**
 * The analysis's pure helpers: response paths of a checked read, consumer fragment names, node
 * containment, argument defaults, edit and target lists, guard simplification. Moved from
 * analyze.ts unchanged; analyze.ts imports them back.
 */
import { createHash } from 'node:crypto';
import { isNonNullType, print, valueToLiteral, type GraphQLArgument, type GraphQLField } from 'graphql';
import type { Edit, LiveQuery } from './analysis-results.ts';
import { CALLED, COMPUTED, ELEMENT } from './analyze-tables.ts';
import type { Ast } from './backend.ts';
import type { ArgValue, Argument, FeedOrigin, PassedValues, SelectionSet } from './ir.ts';
import { graphqlName } from './module-names.ts';
import { isRequiredInput } from './schema-defaults.ts';
import type { CheckedRead, Target } from './analyze.ts';
import { framed, type Lazy } from './text-reads.ts';

/** The key of a read, renamed when the keys its site passes say so. */
export const lookupText = (binding: string, key: string): string => `${binding}?.${key} ?? ${JSON.stringify(key)}`;

/** The response keys from `root` down to `set` (inline fragments add none); undefined when `set` is not under it. */
export function responsePath(root: SelectionSet, set: SelectionSet): string[] | undefined {
  if (root === set) return [];
  for (const inline of root.inline.values()) {
    const found = responsePath(inline, set);
    if (found) return found;
  }
  for (const field of root.fields.values()) {
    const found = field.set && responsePath(field.set, set);
    if (found) return [field.key, ...found];
  }
  return undefined;
}

/** Each variable in printed arguments, with the path to its value in the argument object. */
export function variablePaths(args: readonly Argument[]): string[] {
  const out: string[] = [];
  const visit = (value: ArgValue, path: string): void => {
    if (value.kind === 'variable') out.push(path, value.name);
    else if (value.kind === 'list') value.items.forEach((item, index) => visit(item, `${path}.${index}`));
    else if (value.kind === 'object') for (const field of value.fields) visit(field.value, `${path}.${field.name}`);
  };
  for (const arg of args) visit(arg.value, arg.name);
  return out;
}

/**
 * The pairs of argument path and variable a checked read hands the runtime: one name per
 * path where every root names it alike, else the name each root has for it (in `roots`'
 * order, '' where a root sends no variable there), so that page one of a nested feed is
 * compared with what its parent bound the fragment's argument to.
 */
export function checkedPaths(read: CheckedRead, roots: readonly string[]): (string | string[])[] {
  const own = roots.map((root) => read.rootPaths.get(root) ?? read.paths);
  if (own.every((paths) => JSON.stringify(paths) === JSON.stringify(own[0]))) return [...(own[0] ?? read.paths)];
  const order: string[] = [];
  for (const paths of own) for (let index = 0; index < paths.length; index += 2) if (!order.includes(paths[index]!)) order.push(paths[index]!);
  return order.flatMap((path) => [path, own.map((paths) => {
    for (let index = 0; index < paths.length; index += 2) if (paths[index] === path) return paths[index + 1]!;
    return '';
  })]);
}

/** A parameter path for messages: `columns[].cell`. */
export const pathText = (path: readonly string[]): string => path.join('.').replaceAll(`.${ELEMENT}`, '[]').replaceAll(ELEMENT, '[]');

/** The consumer fragment of a call for what the callee returns at a member path. */
export const consumerName = (base: string, path: readonly string[]): string =>
  path.length
    ? `${base}_${path.map((segment) => (segment === CALLED ? 'result' : segment === COMPUTED ? 'key' : graphqlName(segment))).join('_')}`
    : base;

/** The consumer fragment of one of several types no GraphQL type covers at a member path (`on`), or of all of them. */
export const consumerNameOn = (base: string, path: readonly string[], on: string | false | undefined): string =>
  on ? `${consumerName(base, path)}_${graphqlName(on)}` : consumerName(base, path);

/** The signal of a live query that holds its data: `data`, or a live feed's `pages`. */
export const dataMember = (live: LiveQuery | undefined) => (live?.feed ? 'pages' : 'data');

/** Adjacent text parts of a template, joined. */
export function joinParts(parts: readonly (string | number)[]): (string | number)[] {
  const out: (string | number)[] = [];
  for (const part of parts) {
    if (typeof part === 'string' && typeof out.at(-1) === 'string') out[out.length - 1] += part;
    else out.push(part);
  }
  return out;
}

export const variableIn = (value: ArgValue): boolean =>
  value.kind === 'variable' ||
  (value.kind === 'list' && value.items.some(variableIn)) ||
  (value.kind === 'object' && value.fields.some(dependsOnVariable));

/** Whether an argument's value depends on a variable (a fragment argument, in a fragment). */
export const dependsOnVariable = (argument: Argument): boolean => variableIn(argument.value);

/** A thunk that computes its value once. */
/** `memo` of a value an analysis hands out to run later: under the frame that made it (see text-reads.ts). */
export function lazyValue<T>(get: () => T): Lazy<T> {
  return framed(memo(get));
}

export function memo<T>(get: () => T): () => T {
  let done = false;
  let value: T;
  return () => {
    if (!done) {
      value = get();
      done = true;
    }
    return value;
  };
}

export const within = (node: Ast.Node, container: Ast.Node): boolean =>
  node.pos >= container.pos && node.end <= container.end;

export const constant = (text: string): ArgValue => ({ kind: 'constant', text });

export const shortHash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 8);

/** Whether a field argument may be left out: nullable, or with a default. */
export const isOptionalArgument = (arg: GraphQLArgument): boolean => !isRequiredInput(arg);

/** A non-null field whose arguments are all optional, read as a property: the field with no arguments (see codegen's `$Field`). */
/** The edit distance of two short names. */
export function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

/** The edit distance of two names where a swap of two neighbouring letters is one edit (`txet`, `text`). */
export function swapDistance(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i ? (j ? 0 : i) : j)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      let best = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, rows[i - 2]![j - 2]! + 1);
      rows[i]![j] = best;
    }
  }
  return rows[a.length]![b.length]!;
}

/**
 * The names among `candidates` a string that is none of them is most likely a misspelling of (TACTIQL1019): those that
 * differ from it only in case, else those fewest edits away (`swapDistance`, case ignored), where that is at most 1 for a
 * string of up to four letters, 2 for up to eight and 3 for a longer one, and less than half its length (so `'ix'` is
 * no `id`). Empty when none is that near; more than one when several are as near.
 */
export function nearestNames(name: string, candidates: Iterable<string>): string[] {
  const lower = name.toLowerCase();
  const bound = Math.min(name.length <= 4 ? 1 : name.length <= 8 ? 2 : 3, Math.ceil(name.length / 2) - 1);
  let best = Infinity;
  let found: string[] = [];
  for (const candidate of new Set(candidates)) {
    if (candidate === name) return [];
    const distance = candidate.toLowerCase() === lower ? 0 : swapDistance(lower, candidate.toLowerCase());
    if (distance > bound || distance > best) continue;
    if (distance < best) {
      best = distance;
      found = [];
    }
    found.push(candidate);
  }
  return found.sort();
}

export const readableWithout = (field: GraphQLField<unknown, unknown>): boolean => isNonNullType(field.type) && field.args.every(isOptionalArgument);

/** A field argument's schema default, printed as GraphQL. */
export function printDefault(arg: GraphQLArgument): string | undefined {
  if (arg.default?.literal) return print(arg.default.literal);
  const literal = arg.default && arg.default.value !== undefined ? valueToLiteral(arg.default.value, arg.type) : undefined;
  return literal && print(literal);
}

/** Canonical text of what a spread passes; empty when it passes nothing of note. */
export function passedKey(passed: PassedValues): string {
  if (!passed.values.size && !passed.open.size && passed.restFrom === undefined) return '';
  const values = [...passed.values]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => [key, value.kind === 'unknown' ? '?' : value]);
  return JSON.stringify([values, [...passed.open].sort(), passed.restFrom ?? null]);
}

export function dedupeTargets(targets: readonly Target[]): readonly Target[] {
  if (targets.length < 2) return targets;
  // A late target wins over another one on the same selection: it drops conditions.
  const seen = new Map<SelectionSet, Target>();
  for (const target of targets) if (!seen.get(target.set)?.late) seen.set(target.set, target);
  return seen.size === targets.length ? targets : [...seen.values()];
}

export function lateTargets(targets: readonly Target[]): readonly Target[] {
  return targets.map((target) => (target.late ? target : { ...target, late: true }));
}

/**
 * Leaves out what alternative guards do not decide: `a && b` or `a && !b` is `a`, and
 * `a` or `a && b` is `a`. Branches that read a field on every side then need no
 * `@include` (or a smaller one), so a document only changes when what may be read does.
 * Undefined when one alternative always holds. A guard dropped from `a && !b` keeps the
 * order of the alternative that tests `!b`: what follows it there was safe to evaluate
 * without `b` holding.
 */
export function simplifyGuards(alternatives: readonly (readonly string[])[]): readonly (readonly string[])[] | undefined {
  const complement = (a: string, b: string) => (a.startsWith('!!(') && b === a.slice(1)) || (b.startsWith('!!(') && a === b.slice(1));
  let current = [...alternatives];
  for (let changed = true; changed; ) {
    changed = false;
    if (current.some((parts) => !parts.length)) return undefined;
    // `a` or `a && b`: the second adds nothing.
    const kept = current.filter((parts, index) => !current.some((other, at) =>
      at !== index && other.every((part) => parts.includes(part)) && (other.length < parts.length || at < index)));
    if (kept.length !== current.length) {
      current = kept;
      changed = true;
      continue;
    }
    // `a && b` or `a && !b`: `a`.
    for (let i = 0; i < current.length && !changed; i++) {
      for (let j = i + 1; j < current.length && !changed; j++) {
        const [left, right] = [current[i]!, current[j]!];
        if (left.length !== right.length) continue;
        const only = left.filter((part) => !right.includes(part));
        const other = right.filter((part) => !left.includes(part));
        if (only.length !== 1 || other.length !== 1 || !complement(only[0]!, other[0]!)) continue;
        const negative = only[0]!.startsWith('!!(') ? right : left;
        const merged = negative.filter((part) => part !== only[0] && part !== other[0]);
        current = [...current.filter((_, index) => index !== i && index !== j), merged];
        changed = true;
      }
    }
  }
  return current;
}

/** The edits not inside another one; those inside are already part of its text. */
export function outermost(edits: readonly Edit[]): Edit[] {
  const inside = (edit: Edit, outer: Edit) =>
    outer !== edit && outer.start <= edit.start && edit.end <= outer.end && outer.end - outer.start > edit.end - edit.start;
  return edits.filter((edit) => !edits.some((outer) => inside(edit, outer)));
}

/** The places several ways of getting a feed lead to, together (see `FeedOrigin`). */
export function mergeFeedOrigins(origins: readonly FeedOrigin[]): FeedOrigin {
  const contexts = origins.flatMap((origin) => origin.contexts ?? []);
  return {
    pages: origins.flatMap((origin) => origin.pages),
    params: origins.flatMap((origin) => origin.params),
    ...(contexts.length ? { contexts } : {}),
    lost: origins.find((origin) => origin.lost !== undefined)?.lost,
  };
}
