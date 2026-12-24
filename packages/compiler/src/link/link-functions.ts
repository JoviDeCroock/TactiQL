/**
 * Linking's module-level helpers: the TACTIQL2005 recipe for each reason a site cannot have
 * keys of its own, the fields a validation error points at, flattening a selection,
 * following a fragment's arguments to their values (`follow`, `evaluate`, `substitute`), the
 * variables a document uses, and whether a write reaches a read. Moved from link.ts
 * unchanged; `Linker` (link.ts) and `OperationLink` (operation-link.ts) import them.
 */
import { createHash } from 'node:crypto';
import {
  isInterfaceType,
  visit,
  GraphQLError,
  type ASTNode,
  type DocumentNode,
  type GraphQLSchema,
} from 'graphql';
import {
  atomicText,
  computedKey,
  computedText,
  defaultsKey,
  passedValueKey,
  slotKey,
  walkSelectionSets,
  type Argument,
  type ArgSlot,
  type ArgValue,
  type ComputedArgument,
  type FieldNode,
  type FragmentArgument,
  type FragmentIR,
  type JsLiteral,
  type PassedValue,
  type SelectionSet,
  type SlotDefault,
  type SpreadNode,
  type AmbientValue,
  type AmbientPlace,
  type AmbientWrite,
} from '../ir.ts';
import { codes, formatRecipe, infoOf, type RecipeId } from '../diagnostics/diagnostics.ts';
import { printValue } from '../shared/print.ts';
import type { DocumentOrigin, KeyRefusalCause } from './link.ts';

/** The TACTIQL2005 recipe for each cause a site cannot have keys of its own, which its help shows. */
export const KEY_RECIPES: Readonly<Record<KeyRefusalCause, RecipeId<'TACTIQL2005'>>> = {
  call: 'render-by-name', whole: 'destructure-props', helper: 'read-in-component', feed: 'one-page-size',
  insert: 'one-list-arguments', shared: 'read-on-each-prop', readers: 'one-reader', element: 'element-each',
};

/** The help of a cause's recipe (see `KEY_RECIPES`). */
export function keyRecipeHelp(cause: KeyRefusalCause): string {
  return formatRecipe(infoOf(codes.argumentConflict)!.recipes.find((recipe) => recipe.id === KEY_RECIPES[cause])!);
}

/** The fields and variables a validation error points at, by where they are in the document. */
const lackingBySchema = new WeakMap<GraphQLSchema, Map<string, string[]>>();

/** Per `Interface.field`, the object types the schema says implement the interface that lack the field. */
export function lackingFields(schema: GraphQLSchema): Map<string, string[]> {
  let lacking = lackingBySchema.get(schema);
  if (lacking) return lacking;
  lacking = new Map();
  for (const type of Object.values(schema.getTypeMap())) {
    if (!isInterfaceType(type) || type.name.startsWith('__')) continue;
    for (const implementation of schema.getPossibleTypes(type)) {
      const own = implementation.getFields();
      for (const field of Object.keys(type.getFields())) {
        if (own[field]) continue;
        const key = `${type.name}.${field}`;
        lacking.set(key, [...lacking.get(key) ?? [], implementation.name].sort());
      }
    }
  }
  lackingBySchema.set(schema, lacking);
  return lacking;
}

export function originsOf(document: DocumentNode, error: GraphQLError): DocumentOrigin[] {
  const nodes = new Set<ASTNode>(error.nodes ?? []);
  if (!nodes.size) return [];
  const origins: DocumentOrigin[] = [];
  let definition = '';
  const at = (node: ASTNode, ancestors: readonly (ASTNode | readonly ASTNode[])[]) => {
    if (!nodes.has(node)) return;
    if (node.kind === 'VariableDefinition' || node.kind === 'Variable') {
      origins.push({ definition, variable: node.kind === 'Variable' ? node.name.value : node.variable.name.value });
      return;
    }
    const fields = [...ancestors, node].flatMap((each) => ('kind' in each && each.kind === 'Field' ? [each.alias?.value ?? each.name.value] : []));
    origins.push({ definition, path: fields });
  };
  visit(document, {
    OperationDefinition: (node) => void (definition = node.name?.value ?? ''),
    FragmentDefinition: (node) => void (definition = node.name.value),
    enter: (node, _key, _parent, _path, ancestors) => at(node, ancestors),
  });
  return origins;
}

/** Whether a field in the set, or below it, carries a note for `tactiql print`. */
export const hasNote = (set: SelectionSet): boolean =>
  [...set.fields.values()].some((field) => field.note !== undefined || (!!field.set && hasNote(field.set))) ||
  [...set.inline.values()].some(hasNote);

/** Values of a fragment's arguments; `undefined` is an argument that is not passed. */
export type Env = ReadonlyMap<string, ArgValue | undefined>;

/** In the stack of fragments being linked: a step into a field (see `resolve`). */
export const FIELD_STEP = '\u0000field';
export const TRUE: ArgValue = { kind: 'constant', text: 'true' };
export const constant = (text: string): ArgValue => ({ kind: 'constant', text });
export const variable = (name: string): ArgValue => ({ kind: 'variable', name });
export const hash = (text: string): string => createHash('sha256').update(text).digest('hex');

/** String values: urql leaves them as they are, and changes the text between them. */
const GRAPHQL_STRING = /("{3}[\s\S]*"{3}|"(?:\\.|[^"])*")/g;
/** A comment to the end of its line, and the line breaks after it; or the end of a stretch between strings. */
const LINE_END = /(?:#[^\n\r]+)?(?:[\r\n]+|$)/g;

/**
 * The text urql sends for a document: it prints the document again (as the compiler does, see
 * `printSelections`), then drops comments and blank lines, ends each stretch of text before a string value with
 * a line break (`todo(id: \n"1")`) and trims the end. Emitting that text, rather than letting
 * urql change it, keeps it equal to the manifest's text whichever cache exchange formats it.
 * This is `sanitizeDocument` of @urql/core; a test sends every operation of the fixture app and
 * of examples/todos through urql's own fetchExchange to pin it (`persisted-wire.test.ts`).
 */
export const asSent = (text: string): string =>
  text.split(GRAPHQL_STRING).map((part, index) => (index % 2 === 0 ? part.replace(LINE_END, '\n') : part)).join('').trim();
export const graphqlName = (text: string): string => {
  const name = text.replace(/[^A-Za-z0-9_]/g, '_');
  return /^[0-9]/.test(name) ? `_${name}` : name;
};
export const printed = (value: ArgValue | undefined): string => (value ? printValue(value) : '');
/** The prop a fragment argument is passed as, for messages. */
export const propOf = (arg: FragmentArgument): string => (arg.computed ? computedText(arg.computed) : arg.slot.path.at(-1) ?? arg.name);

export const byKey = <T>(map: ReadonlyMap<string, T>): T[] =>
  [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, value]) => value);

/** Spreads in source order, so "first" and "second" in messages mean what they say. */
export const bySite = (set: SelectionSet): SpreadNode[] =>
  byKey(set.spreads).sort((a, b) => a.start - b.start);

/** Map key a linked spread prints under; sorting by it sorts by the printed line. */
export const spreadKey = (spread: SpreadNode): string =>
  spread.name + (spread.include === undefined ? '' : ` @include(if: $${spread.include})`) + (spread.defer === undefined ? '' : ` @defer ${spread.defer}`);

/** A field that ends up in a response object, and the spread of the set it came through. */
export interface ReachedField {
  readonly field: FieldNode;
  /** The type the field is selected on. */
  readonly parent: string;
  readonly via: SpreadNode | undefined;
}

/** What a selection set puts into its response object, through fragments too. */
export interface Flat {
  readonly fields: Map<string, ReachedField[]>;
  /** Every fragment spread applying to the object, with the spread of the set it came through. */
  readonly spreads: { node: SpreadNode; via: SpreadNode | undefined }[];
}

/** Everything that ends up in one response object. */
type ResponseObject = Flat;

function flatten(set: SelectionSet, fragments: ReadonlyMap<string, FragmentIR>, memo: Map<SelectionSet, Flat>): Flat {
  const known = memo.get(set);
  if (known) return known;
  const flat: Flat = { fields: new Map(), spreads: [] };
  memo.set(set, flat);
  // What one spread brings in is listed once, however many ways it gets there inside
  // the fragment: fragments spread on every level would otherwise multiply.
  const seen = new Map<SpreadNode | undefined, Set<FieldNode | SpreadNode>>();
  const first = (via: SpreadNode | undefined, item: FieldNode | SpreadNode) => {
    let items = seen.get(via);
    if (!items) seen.set(via, (items = new Set()));
    return items.has(item) ? false : (items.add(item), true);
  };
  const add = (key: string, reached: ReachedField) => {
    if (!first(reached.via, reached.field)) return;
    const list = flat.fields.get(key);
    if (list) list.push(reached);
    else flat.fields.set(key, [reached]);
  };
  const addSpread = (node: SpreadNode, via: SpreadNode | undefined) => {
    if (first(via, node)) flat.spreads.push({ node, via });
  };
  for (const [key, field] of set.fields) add(key, { field, parent: set.type, via: undefined });
  for (const inline of set.inline.values()) {
    const inner = flatten(inline, fragments, memo);
    for (const [key, list] of inner.fields) for (const reached of list) add(key, reached);
    for (const spread of inner.spreads) addSpread(spread.node, spread.via);
  }
  for (const node of set.spreads.values()) {
    addSpread(node, undefined);
    const fragment = fragments.get(node.name);
    if (!fragment) continue;
    const inner = flatten(fragment.set, fragments, memo);
    for (const [key, list] of inner.fields) for (const reached of list) add(key, { ...reached, via: node });
    for (const spread of inner.spreads) addSpread(spread.node, node);
  }
  return flat;
}

/**
 * Visits the response objects selection sets build together, from the outside in:
 * fields with one response key merge into one object, whichever fragment they come
 * from. `via` is the spread of the outermost sets everything came through.
 */
export function visitObjects(
  groups: readonly { set: SelectionSet; via: SpreadNode | undefined }[],
  fragments: ReadonlyMap<string, FragmentIR>,
  memo: Map<SelectionSet, Flat>,
  visit: (object: ResponseObject) => void,
): void {
  const object: ResponseObject = { fields: new Map(), spreads: [] };
  for (const { set, via } of groups) {
    const flat = flatten(set, fragments, memo);
    for (const [key, list] of flat.fields) {
      const merged = object.fields.get(key) ?? [];
      for (const reached of list) merged.push({ ...reached, via: via ?? reached.via });
      object.fields.set(key, merged);
    }
    for (const spread of flat.spreads) object.spreads.push({ node: spread.node, via: via ?? spread.via });
  }
  visit(object);
  for (const list of object.fields.values()) {
    const children = list.flatMap(({ field, via }) => (field.set ? [{ set: field.set, via }] : []));
    if (children.length) visitObjects(children, fragments, memo, visit);
  }
}

/** A fragment specialized for one set of argument values, and the spreads that use it. */
export interface Specialization {
  readonly child: FragmentIR;
  /** Every argument value, in a form no two different sets of values share. */
  readonly signature: string;
  /** The argument values themselves. */
  readonly env: ReadonlyMap<string, ArgValue | undefined>;
  readonly fragment: FragmentIR;
  readonly uses: { set: SelectionSet; node: SpreadNode }[];
  /** The keys of its own it is linked with, for a site that has them (see `KeyPlan`). */
  readonly keys?: Keys | undefined;
}

/** What a specialization under a site with keys of its own aliases (see `KeyPlan`). */
export interface Keys {
  readonly renames: ReadonlyMap<string, string>;
  /** Why, for `tactiql print`. */
  readonly note: string;
  /** Where the site is (`Page.tsx:12:7`), for the development check. */
  readonly site: string;
  /** Tells specializations apart. */
  readonly id: string;
}

const isRecord = (value: JsLiteral | undefined): value is { readonly [key: string]: JsLiteral } =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** `expr?.segment`, as JavaScript source; `atomic` when `expr` needs no parentheses. */
export const member = (expr: string, atomic: boolean, segment: string): string =>
  (atomic ? expr : `(${expr})`) + (/^[A-Za-z_$][\w$]*$/.test(segment) ? `?.${segment}` : `?.[${JSON.stringify(segment)}]`);

/**
 * What a child's argument gets when a caller passes `value` for the level `level` of
 * its slot's path (`undefined`: nothing): JavaScript reads the rest of the path from
 * it, taking each level's default where a value is `undefined`. Undefined when the
 * last level is not passed either, which leaves the argument to its own default.
 */
function fromLevel(spread: SpreadNode, arg: FragmentArgument, level: number, value: JsLiteral | undefined): PassedValue | undefined {
  const { path } = arg.slot;
  for (let at = level; at <= path.length; at++) {
    if (at > level) value = isRecord(value) ? value[path[at - 1]!] : undefined;
    if (value !== undefined) continue;
    if (at === path.length) return undefined;
    const fallback = arg.defaults[at]!;
    if (fallback.kind === 'dynamic') {
      return { kind: 'unknown', reason: 'default', text: fallback.text, start: spread.start, end: spread.end };
    }
    if (fallback.kind === 'literal') value = fallback.value;
  }
  return { kind: 'literal', value: value! };
}

/**
 * Follows the rest of a child's slot path from what a caller passes for level `level`
 * of it, in the caller's terms. Defaults of the levels in between are applied as
 * JavaScript applies them; the last level's is left to the argument.
 */
export function follow(spread: SpreadNode, arg: FragmentArgument, level: number, value: PassedValue): PassedValue | undefined {
  const { path } = arg.slot;
  const rest = path.slice(level);
  switch (value.kind) {
    case 'literal':
      return fromLevel(spread, arg, level, value.value);
    case 'hoist': {
      let expr = value.expr;
      let atomic = /^[\w$.?]+$/.test(expr);
      for (let at = level; at < path.length; at++) {
        const fallback = arg.defaults[at]!;
        if (fallback.kind === 'dynamic') {
          return { kind: 'unknown', reason: 'default', text: fallback.text, start: spread.start, end: spread.end };
        }
        if (fallback.kind === 'literal') {
          const operand = atomic ? expr : `(${expr})`;
          expr = `(${operand} === undefined ? ${JSON.stringify(fallback.value)} : ${operand})`;
          atomic = true;
        }
        expr = member(expr, atomic, path[at]!);
        atomic = true;
      }
      return { ...value, expr, hint: rest.at(-1) ?? value.hint };
    }
    case 'slot': {
      // The caller's own slot, one level per segment deeper. The caller's defaults
      // apply first; where it has none at the level it passes, the child's does, and
      // below that level only the child's can.
      const slot: ArgSlot = { index: value.slot.index, path: [...value.slot.path, ...rest] };
      const own = value.defaults;
      const defaults: SlotDefault[] = own.slice(0, -1);
      defaults.push(own.at(-1)!.kind === 'none' ? arg.defaults[level]! : own.at(-1)!);
      defaults.push(...arg.defaults.slice(level + 1));
      const label = rest.length ? graphqlName(slot.path.join('_')) : value.label;
      return { ...value, slot, label, defaults };
    }
    case 'computed':
      // A primitive: nothing below it.
      return rest.length ? { kind: 'unknown', reason: 'local', text: computedText(value.computed), start: spread.start, end: spread.end } : value;
    case 'ambient': {
      // Read further into what it holds, as JavaScript does: each level's literal default where it is `undefined`.
      let { template, text } = value.value;
      for (let at = level; at < path.length; at++) {
        const fallback = arg.defaults[at]!;
        if (fallback.kind === 'dynamic') {
          return { kind: 'unknown', reason: 'default', text: fallback.text, start: spread.start, end: spread.end };
        }
        if (fallback.kind === 'literal') template = ['((', ...template, ') === undefined ? ', JSON.stringify(fallback.value), ' : (', ...template, '))'];
        const segment = path[at]!;
        template = ['(', ...template, ')', /^[A-Za-z_$][\w$]*$/.test(segment) ? `?.${segment}` : `?.[${JSON.stringify(segment)}]`];
        text = member(text, /^[\w$.?]+$/.test(text), segment);
      }
      return level === path.length ? value : { kind: 'ambient', value: { ...value.value, template, text, expr: text, hint: rest.at(-1) ?? value.value.hint } };
    }
    case 'object': {
      // The object as a whole is no argument's value: only its members are followed.
      if (!rest.length) return { kind: 'unknown', reason: 'local', text: value.text, start: value.start, end: value.end };
      const member = value.members.find(([name]) => name === path[level]);
      return member ? follow(spread, arg, level + 1, member[1]) : fromLevel(spread, arg, level + 1, undefined);
    }
    case 'unknown':
      return value;
  }
}

/** Most arguments a fragment passes through to the fragments it spreads. */
export const MAX_PASSED_THROUGH = 32;

/** Identifies an argument by what it stands for: one per slot, use, type and defaults. */
export const argumentKey = (arg: Pick<FragmentArgument, 'use' | 'type' | 'slot' | 'defaults' | 'computed'>): string =>
  JSON.stringify([arg.use, arg.type, slotKey(arg.slot), defaultsKey(arg.defaults), ...(arg.computed ? [computedKey(arg.computed)] : [])]);

/** Whether `arg` is the argument a caller's slot passed on as `passed` becomes. */
export function sameArgument(arg: FragmentArgument, use: FragmentArgument['use'], type: string, passed: { slot: ArgSlot; defaults: readonly SlotDefault[] }): boolean {
  return !arg.computed && arg.use === use && arg.type === type && slotKey(arg.slot) === slotKey(passed.slot) &&
    defaultsKey(arg.defaults) === defaultsKey(passed.defaults);
}

/**
 * What a spread passes for a child's argument, in the spreading root's terms;
 * `undefined` when the slot itself is not passed and the argument's default applies.
 */
export function lookup(spread: SpreadNode, arg: FragmentArgument): PassedValue | undefined {
  const { passed } = spread;
  const { slot } = arg;
  const unknown = (reason: 'whole' | 'opaque'): PassedValue =>
    ({ kind: 'unknown', reason, text: '', start: spread.start, end: spread.end });
  if (passed.restFrom !== undefined && slot.index >= passed.restFrom) return unknown('opaque');
  const [first] = slot.path;
  if (first !== undefined && passed.literal.has(slot.index)) {
    const property = passed.values.get(passedValueKey(slot.index, first));
    if (property) return follow(spread, arg, 1, property);
    if (passed.cloned) return { kind: 'unknown', reason: 'cloned', text: passed.cloned.text, start: spread.start, end: spread.end };
    // Not passed by name: only a spread attribute could hold it.
    return passed.open.has(slot.index) ? unknown('whole') : fromLevel(spread, arg, 1, undefined);
  }
  const whole = passed.values.get(passedValueKey(slot.index));
  // JSX props as a whole are an object the compiler never sees as one value.
  if (!whole && first === undefined && passed.literal.has(slot.index)) return unknown('opaque');
  return whole ? follow(spread, arg, 0, whole) : fromLevel(spread, arg, 0, undefined);
}

/** One leaf of a computed argument, as the plain argument of its slot. */
export const leafArgument = (arg: FragmentArgument, leaf: ComputedArgument['leaves'][number]): FragmentArgument =>
  ({ name: arg.name, slot: leaf.slot, use: 'value', type: arg.type, default: undefined, defaults: leaf.defaults });

/**
 * A computed argument in the terms of a spread's root, when what the spread passes for
 * its leaves is literals and the root's own slots: the same computation over those
 * slots, which the root takes as an argument of its own; with one slot passed as it is,
 * that slot (`passed`). Undefined when a leaf is passed anything else, or no slot at all.
 */
export function composed(spread: SpreadNode, arg: FragmentArgument):
  | { computed: ComputedArgument; passed?: undefined }
  | { passed: { slot: ArgSlot; label: string; defaults: readonly SlotDefault[] }; computed?: undefined }
  | undefined {
  const computed = arg.computed!;
  const leaves: { slot: ArgSlot; defaults: readonly SlotDefault[]; label: string }[] = [];
  const add = (leaf: { slot: ArgSlot; defaults: readonly SlotDefault[]; label: string }) => {
    const index = leaves.findIndex((other) => slotKey(other.slot) === slotKey(leaf.slot) && defaultsKey(other.defaults) === defaultsKey(leaf.defaults));
    return index < 0 ? leaves.push({ slot: leaf.slot, defaults: leaf.defaults, label: leaf.label }) - 1 : index;
  };
  const texts: (string | number)[][] = [];
  for (const leaf of computed.leaves) {
    const passed = lookup(spread, leafArgument(arg, leaf));
    const text = leafText(passed, leaf);
    if (text !== undefined) {
      texts.push([text]);
      continue;
    }
    if (passed?.kind === 'computed') {
      // The caller's computation over its own slots, with the leaf's default where it is undefined.
      const parts = passed.computed.template.map((part) => (typeof part === 'number' ? add(passed.computed.leaves[part]!) : part));
      const fallback = leaf.defaults.at(-1)!;
      const atomic = parts.length === 1 && typeof parts[0] === 'number';
      texts.push(fallback.kind === 'literal'
        ? ['((', ...parts, `) === undefined ? ${atomicText(JSON.stringify(fallback.value))} : (`, ...parts, '))']
        : atomic ? parts : ['(', ...parts, ')']);
      continue;
    }
    if (passed?.kind !== 'slot' || passed.defaults.at(-1)!.kind === 'dynamic') return undefined;
    texts.push([add(passed)]);
  }
  if (!leaves.length) return undefined;
  const template: (string | number)[] = [];
  for (const part of computed.template.flatMap((part) => (typeof part === 'number' ? texts[part]! : [part]))) {
    if (typeof part === 'string' && typeof template.at(-1) === 'string') template[template.length - 1] += part;
    else template.push(part);
  }
  // `n` passed on as `size` itself: an argument like any prop passed through.
  if (template.length === 1 && template[0] === 0) return { passed: leaves[0]! };
  return { computed: { template, leaves } };
}

/** A plain value argument as a computation of its one slot, for a caller that computes what it passes. */
export const asComputed = (arg: FragmentArgument): FragmentArgument =>
  ({ ...arg, computed: { template: [0], leaves: [{ slot: arg.slot, defaults: arg.defaults, label: propOf(arg) }] } });

/**
 * A value every query can compute passed for a child's prop, with the prop's literal
 * default where the value is `undefined`, as when the child destructures it.
 */
export function ambientDefaulted(value: Extract<PassedValue, { kind: 'ambient' }>['value'], leaf: SlotDefault): Extract<PassedValue, { kind: 'ambient' }>['value'] {
  if (leaf.kind !== 'literal') return value;
  const instead = atomicText(JSON.stringify(leaf.value));
  const text = atomicText(value.text);
  const defaulted = `(${text} === undefined ? ${instead} : ${text})`;
  return { ...value, template: ['((', ...value.template, `) === undefined ? ${instead} : (`, ...value.template, '))'], text: defaulted, expr: defaulted };
}

/** A leaf's value as JavaScript text, when it is a literal or left to a literal default. */
export function leafText(passed: PassedValue | undefined, leaf: ComputedArgument['leaves'][number]): string | undefined {
  if (passed?.kind === 'literal') return atomicText(JSON.stringify(passed.value));
  if (passed !== undefined) return undefined;
  const fallback = leaf.defaults.at(-1)!;
  return fallback.kind === 'literal' ? atomicText(JSON.stringify(fallback.value)) : fallback.kind === 'none' ? 'undefined' : undefined;
}

/**
 * The value of a computation of literals. Its text is the compiler's own: literals and
 * operators that run no code of the program (see `ComputedArgument`).
 */
export function evaluate(text: string): unknown {
  return new Function(`"use strict"; return (${text});`)() as unknown;
}

export function substitute(value: ArgValue, env: Env | undefined): ArgValue | undefined {
  if (!env) return value;
  switch (value.kind) {
    case 'constant':
      return value;
    case 'variable':
      return env.has(value.name) ? env.get(value.name) : value;
    case 'list':
      return { kind: 'list', items: value.items.map((item) => substitute(item, env) ?? constant('null')) };
    case 'object':
      return { kind: 'object', fields: substituteArguments(value.fields, env) };
  }
}

/** Arguments whose fragment argument is not passed are left out, as GraphQL does. */
export function substituteArguments(args: readonly Argument[], env: Env | undefined): Argument[] {
  const out: Argument[] = [];
  for (const arg of args) {
    const value = substitute(arg.value, env);
    if (value) out.push({ name: arg.name, value });
  }
  return out;
}

/** An `@include` guard after substitution: a variable, none (`true`), or dropped (`false`). */
export function resolveInclude(name: string | undefined, env: Env | undefined): string | undefined | false {
  if (name === undefined || !env || !env.has(name)) return name;
  const value = env.get(name);
  if (!value) return name;
  if (value.kind === 'variable') return value.name;
  if (value.kind === 'constant' && value.text === 'false') return false;
  return undefined;
}

export function collectVariables(value: ArgValue, used: Set<string>): void {
  if (value.kind === 'variable') used.add(value.name);
  else if (value.kind === 'list') for (const item of value.items) collectVariables(item, used);
  else if (value.kind === 'object') for (const field of value.fields) collectVariables(field.value, used);
}

/**
 * The fields of a fragment whose arguments use some of `args`, as its source reads them:
 * `comments({ first: comments })`, the path below the fragment's parameter included.
 */
export function readsWith(set: SelectionSet, args: readonly FragmentArgument[], path: readonly string[] = []): string[] {
  const byName = new Map(args.map((arg) => [arg.name, arg]));
  const shown = (value: ArgValue): string =>
    value.kind === 'variable' && byName.has(value.name) ? propOf(byName.get(value.name)!) : printValue(value);
  const found: string[] = [];
  for (const field of set.fields.values()) {
    const used = new Set<string>();
    for (const arg of field.args) collectVariables(arg.value, used);
    const name = [...path, field.name].join('.');
    if ([...used].some((variable) => byName.has(variable))) {
      found.push(`${name}({ ${field.args.map((arg) => `${arg.name}: ${shown(arg.value)}`).join(', ')} })`);
    }
    if (field.set) found.push(...readsWith(field.set, args, [...path, field.name]));
  }
  for (const inline of set.inline.values()) found.push(...readsWith(inline, args, path));
  return [...new Set(found)];
}

/** Variables a selection set uses, without crossing into fragments. */
export function usedVariables(set: SelectionSet, used = new Set<string>()): Set<string> {
  walkSelectionSets(set, (inner) => {
    for (const field of inner.fields.values()) {
      for (const arg of field.args) collectVariables(arg.value, used);
      if (field.include !== undefined) used.add(field.include);
    }
    for (const spread of inner.spreads.values()) {
      for (const arg of spread.bindings ?? []) collectVariables(arg.value, used);
      if (spread.include !== undefined) used.add(spread.include);
    }
  });
  return used;
}

/**
 * Linking state that outlives a single operation: the complete argument list of each
 * fragment, including the arguments it only passes on to the fragments it spreads.
 */

/**
 * The ambient values a fragment's function reads: its own, and those it passes on as a
 * child's argument (see `PassedValue`), computed where the query starts all the same.
 */
export function ambientRead(fragment: FragmentIR): readonly Pick<AmbientValue, 'text' | 'contextKeys' | 'places' | 'file' | 'start' | 'end'>[] {
  const out: Pick<AmbientValue, 'text' | 'contextKeys' | 'places' | 'file' | 'start' | 'end'>[] = [...(fragment.ambient ?? [])];
  walkSelectionSets(fragment.set, (set) => {
    for (const spread of set.spreads.values()) {
      const add = (passed: PassedValue): void => {
        if (passed.kind === 'object') for (const [, member] of passed.members) add(member);
        if (passed.kind === 'ambient' && !out.some((other) => other.start === passed.value.start && other.file === passed.value.file)) out.push(passed.value);
      };
      for (const passed of spread.passed.values.values()) add(passed);
    }
  });
  return out;
}

/** Whether a write changes what is read at a place below the same binding (see `checkWrites`). */
export function writeReaches(write: AmbientWrite, place: AmbientPlace): boolean {
  if (write.binding !== place.binding) return false;
  const shared = Math.min(write.path.length, place.path.length);
  for (let index = 0; index < shared; index++) {
    const step = write.path[index]!;
    const other = place.path[index]!;
    if (step !== other && step !== '*' && other !== '*') return false;
  }
  // At or inside the value read; on the way there, only the next step's name.
  if (write.path.length >= place.path.length) return true;
  const next = place.path[write.path.length]!;
  return write.names === '*' || next === '*' || write.names.includes(next);
}

/** Whether an argument value can be sent again: literals and the operation's own variables. */
export function replayable(value: ArgValue, variables: ReadonlySet<string>): boolean {
  switch (value.kind) {
    case 'constant': return true;
    case 'variable': return variables.has(value.name);
    case 'list': return value.items.every((item) => replayable(item, variables));
    case 'object': return value.fields.every((field) => replayable(field.value, variables));
  }
}

/** An argument value with its variables renamed. */
export function renameIn(value: ArgValue, rename: (name: string) => string): ArgValue {
  switch (value.kind) {
    case 'constant': return value;
    case 'variable': return { kind: 'variable', name: rename(value.name) };
    case 'list': return { kind: 'list', items: value.items.map((item) => renameIn(item, rename)) };
    case 'object': return { kind: 'object', fields: value.fields.map((field) => ({ name: field.name, value: renameIn(field.value, rename) })) };
  }
}

/** A deep copy of a selection set (its fields' sets copied too; spreads shared). */
export function cloneSet(set: SelectionSet): SelectionSet {
  return {
    type: set.type,
    fields: new Map([...set.fields].map(([key, field]) => [key, { ...field, set: field.set && cloneSet(field.set) }])),
    inline: new Map([...set.inline].map(([type, inner]) => [type, cloneSet(inner)])),
    spreads: new Map(set.spreads),
  };
}
