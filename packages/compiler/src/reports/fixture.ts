/**
 * `tactiql print --fixture <Component>`: the smallest object a component that receives
 * schema data reads, as a `mock()` call to paste into a test. It has every field the
 * component's fragment selects, and those of the fragments it spreads (its children),
 * each with a placeholder value of its type; a field with arguments is written by its
 * name, which `mock()` answers whatever the arguments.
 *
 * A value of an interface or union is printed as one of its object types, with the
 * fields that type gets: the first type the component narrows to, or the one asked for
 * (`--type User`). Its `__typename` says which, and a comment names the others.
 *
 * The fixture is the value the parameter takes: in a list for a list prop
 * (`[mock<Todo>({ ... })]`), and a custom scalar's value is one of the type `scalars`
 * configures (`{ amount: 0, currency: 'currency' }`, `new URL(...)`), which `mock()` is
 * told not to treat as schema data (`{ scalars: ['price'] }`). A type the compiler
 * cannot make a value of (a class of the project) is printed as `undefined as never`, and
 * `needs` says the fixture needs a value there.
 *
 * A function that reads a live query itself gets `mockLive(current, mock<Todo>({ ... }))`
 * with what it and the children it hands the data to read, and what the functions it renders
 * or calls read of the same live query themselves (`readers`). A definition that returns an
 * object gets one of its members (`mockLive(current, { todo: mock<Todo>({ ... }), me: mock<User>({ ... }) })`).
 */
import {
  getNamedType,
  getNullableType,
  isEnumType,
  isInputObjectType,
  isListType,
  isNonNullType,
  Kind,
  parse,
  type ArgumentNode,
  type FragmentDefinitionNode,
  type GraphQLArgument,
  type GraphQLInputType,
  type GraphQLOutputType,
  type SelectionNode,
  type SelectionSetNode,
  type ValueNode,
} from 'graphql';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { Compiler } from '../compiler/compiler.ts';
import type { FragmentIR, OperationIR, SelectionSet } from '../ir.ts';
import { modulesNamingFunction } from './scope.ts';

/**
 * A field of the fixture: a printed value, or an object of fields; in a list when `list`. A
 * custom scalar's value is `scalar`; a leaf the schema lets be null is `nullable`. An object
 * selected with arguments the operation sends as variables is printed as a function of them
 * (`args`). A `mock` is an object of schema data in a `mock<On>(...)` call: a member of what a
 * live query's definition returns.
 */
type Value =
  | { kind: 'leaf'; text: string; list: number; scalar?: true; nullable?: true; boolean?: true }
  | { kind: 'object'; fields: Map<string, Value>; list: number; nullable?: true; args?: FieldArgs }
  | { kind: 'mock'; on: string; fields: Map<string, Value>; list: number };

/**
 * The arguments of a field that its operations send as variables, in the order the schema
 * has them, with a test of a sample value for the comment that shows how to answer per value;
 * `page`, the one a feed's page function changes, with the value of its first page as the
 * page function's default writes it (undefined without one).
 */
/**
 * The argument a feed's page function changes: the argument (`input`), the path a test reads
 * the page's value at (`input.skip`, `options?.skip` where the argument may be null), the other
 * paths the same value is sent at (a parameter written into two arguments), and its first page's value.
 */
interface Page {
  arg: string;
  path: string;
  also: string[];
  first: string | undefined;
}

interface FieldArgs {
  params: Map<string, string>;
  /** The arguments that cannot be null: a field of the same name takes their value. */
  required: Set<string>;
  page?: Page;
}

export interface Fixture {
  /** The component (or function) that receives the data. */
  component: string;
  fragment: string;
  file: string;
  /** The schema type, which is the generated type of the same name. */
  on: string;
  /** `mock<Todo>({ ... })`, in the lists, Maps, Sets and records the parameter holds it in (`[mock<Todo>({ ... })]`, `new Map([['key', [mock<Todo>({ ... })]]])`). */
  code: string;
  /** The parameter the fixture is for: its index, and the prop (property of it) when the data is one. */
  parameter?: { index: number; property?: string };
  /** How many lists the parameter holds the data in (`todos: readonly Todo[]` is 1); left out when none. */
  list?: number;
  /**
   * The fields that need a value the compiler could not write, each as `path: what`
   * (`price: a Money, configured as Decimal`): `undefined as never` is printed there.
   */
  needs?: string[];
  /**
   * For a live query: the functions the component renders or calls that read it themselves,
   * whose reads the fixture has too (a test that renders the component renders them).
   */
  readers?: { component: string; file: string }[];
  /**
   * The object types the fixture could be printed as instead, where the component reads
   * a value of an interface or union: each one a `--type` (`types` in the API) to print.
   * Left out when it reads none.
   */
  types?: string[];
}

export interface FixtureOptions {
  /** At a value of an interface or union that can be this object type, print that type. */
  type?: string | undefined;
}

/** The fixtures of every fragment of the functions named `name` (a component has one per parameter that receives data). */
export function fixturesOf(compiler: Compiler, name: string, options: FixtureOptions = {}): Fixture[] {
  const out: Fixture[] = [];
  // Only a module whose text can name a function so can have one (see scope.ts).
  for (const file of modulesNamingFunction(compiler, name)) {
    const analysis = compiler.analyze(file);
    if (!analysis) continue;
    // What the function reads of each live query itself, by the definition: one `mockLive()` call each.
    const lives = new Map<string, LiveGroup>();
    for (const fragment of analysis.fragments.values()) {
      const owner = analysis.ownerOf(fragment);
      // A callback written in the component (`onSelect={(x) => x.author.name}`) is not a
      // parameter of it: what it reads is part of the fixture of the data it is called with.
      if (owner.function !== name || owner.calledBy) continue;
      if (fragment.consumer) {
        const live = analysis.liveFixtureOf(fragment);
        if (!live) continue;
        const group = lives.get(fragment.consumer) ?? { live: live.live, list: live.list, first: fragment, parts: [], readers: [] };
        lives.set(fragment.consumer, group);
        group.parts.push({ fragment, path: live.path, partList: live.partList });
        continue;
      }
      out.push(fixtureOf(compiler, fragment, options, name));
    }
    if (!lives.size) continue;
    readersBelow(compiler, file, name, lives);
    for (const group of lives.values()) out.push(liveFixture(compiler, group, options, name));
  }
  return out.sort((a, b) => (a.fragment < b.fragment ? -1 : a.fragment > b.fragment ? 1 : 0));
}

/** What a function and the functions below it read of one live query (see `fixturesOf`). */
interface LiveGroup {
  /** The live query as the function names it. */
  live: string;
  /** Whether its data is a list (a feed's pages). */
  list: boolean;
  first: FragmentIR;
  /** Each fragment, with where in what the definition returns it reads. */
  parts: { fragment: FragmentIR; path: readonly string[]; partList: boolean }[];
  readers: { component: string; file: string }[];
}

/**
 * Adds what the functions a function renders or calls, and those below them, read of the
 * live queries it reads itself: a test that renders it renders them, on the same live query.
 */
function readersBelow(compiler: Compiler, file: string, name: string, lives: Map<string, LiveGroup>): void {
  const queue = [{ file, name }];
  const seen = new Set([`${file}#${name}`]);
  for (let index = 0; index < queue.length; index++) {
    const entry = queue[index]!;
    const analysis = compiler.analyze(entry.file);
    for (const reference of analysis?.screenOf(entry.name)?.references ?? []) {
      const key = `${reference.file}#${reference.name}`;
      if (reference.definition || seen.has(key)) continue;
      seen.add(key);
      queue.push({ file: reference.file, name: reference.name });
      const below = compiler.analyze(reference.file);
      if (!below) continue;
      for (const fragment of below.fragments.values()) {
        const owner = below.ownerOf(fragment);
        const group = fragment.consumer !== undefined ? lives.get(fragment.consumer) : undefined;
        if (!group || owner.function !== reference.name || owner.calledBy) continue;
        const live = below.liveFixtureOf(fragment);
        if (!live) continue;
        group.parts.push({ fragment, path: live.path, partList: live.partList });
        if (!group.readers.some((reader) => reader.component === reference.name && reader.file === reference.file)) {
          group.readers.push({ component: reference.name, file: reference.file });
        }
      }
    }
  }
}

/** The `mockLive()` call of a live query: every part read of what its definition returns, each in a `mock()` of its type. */
function liveFixture(compiler: Compiler, group: LiveGroup, options: FixtureOptions, component: string): Fixture {
  const context: Collecting = { compiler, options, typeOf: new WeakMap(), spread: new WeakMap(), types: new Set(), needs: [], ids: new Map(), idOf: new WeakMap() };
  const parts = new Map<string, { on: string; fields: Map<string, Value>; path: readonly string[]; list: boolean }>();
  for (const part of group.parts) {
    // A member it reads nothing of is a mock of its type all the same: mockLive() takes all of what the definition returns.
    const key = part.path.join('.');
    let root = parts.get(key);
    if (!root) {
      root = { on: part.fragment.on, fields: new Map(), path: part.path, list: part.partList };
      parts.set(key, root);
      context.spread.set(root.fields, new Set());
    }
    context.spread.get(root.fields)!.add(part.fragment.name);
    collect(context, part.fragment.set, root.fields, [part.fragment.name], part.fragment.file, part.path);
  }
  const whole = parts.get('');
  let value: Value;
  if (whole) {
    // What the definition returns whole: a list of one item is read like each item of its list.
    value = { kind: 'mock', on: whole.on, fields: whole.fields, list: group.list ? 1 : 0 };
  } else {
    // An object of what the definition returns (`{ todo, me }`), each member read in a `mock()` of its type.
    const top = new Map<string, Value>();
    for (const part of parts.values()) {
      let into = top;
      for (const key of part.path.slice(0, -1)) {
        const existing = into.get(key);
        const fields = existing?.kind === 'object' ? existing.fields : new Map<string, Value>();
        into.set(key, { kind: 'object', fields, list: 0 });
        into = fields;
      }
      into.set(part.path.at(-1)!, { kind: 'mock', on: part.on, fields: part.fields, list: part.list ? 1 : 0 });
    }
    value = { kind: 'object', fields: top, list: group.list ? 1 : 0 };
  }
  return {
    component,
    fragment: group.first.name,
    file: group.first.file,
    on: group.first.on,
    code: `mockLive(${group.live}, ${print(value, '')})`,
    ...(group.readers.length ? { readers: group.readers } : {}),
    ...(context.types.size ? { types: [...context.types].sort() } : {}),
    ...(context.needs.length ? { needs: context.needs } : {}),
  };
}

/** The fixture of one fragment of a function (see `fixturesOf`). */
export function fixtureOf(compiler: Compiler, fragment: FragmentIR, options: FixtureOptions = {}, component?: string): Fixture {
  const analysis = compiler.analyze(fragment.file);
  const slot = analysis?.fixtureSlotOf(fragment);
  const { code, types, needs } = printFixture(compiler, fragment, options, slot?.list ?? 0, slot?.boxes);
  return {
    component: component ?? analysis?.ownerOf(fragment).function ?? '',
    fragment: fragment.name,
    file: fragment.file,
    on: fragment.on,
    code,
    ...(slot ? { parameter: { index: slot.index, ...(slot.property !== undefined ? { property: slot.property } : {}) } } : {}),
    ...(slot?.list ? { list: slot.list } : {}),
    ...(types.length ? { types } : {}),
    ...(needs.length ? { needs } : {}),
  };
}

export function fixtureCode(compiler: Compiler, fragment: FragmentIR, options: FixtureOptions = {}): string {
  return fixtureOf(compiler, fragment, options).code;
}

/** What collecting needs besides the selection: the choice of object types, and which fragments each object already has. */
interface Collecting {
  compiler: Compiler;
  options: FixtureOptions;
  /** The object type each printed object is, once chosen. */
  typeOf: WeakMap<Map<string, Value>, string>;
  /**
   * The fragments spread into each printed object. Per object, not per fixture: a
   * fragment spread at two places (`Leaf(todo)`, `Leaf(todo.parent)`) fills both.
   */
  spread: WeakMap<Map<string, Value>, Set<string>>;
  /** Every object type an abstract value could have been printed as. */
  types: Set<string>;
  /** Fields that need a value the compiler could not write (see `Fixture.needs`). */
  needs: string[];
  /** The last key given to an object of each type, and each object's: distinct per object, so a normalized cache keeps them apart. */
  ids: Map<string, number>;
  idOf: WeakMap<Map<string, Value>, number>;
  /** The variables a feed's page function changes in the operation being collected, with its first page's value. */
  pageVariables?: Map<string, string | undefined>;
}

function printFixture(
  compiler: Compiler,
  fragment: FragmentIR,
  options: FixtureOptions,
  list: number,
  boxes?: readonly string[],
): { code: string; types: string[]; needs: string[] } {
  const root = new Map<string, Value>();
  const context: Collecting = { compiler, options, typeOf: new WeakMap(), spread: new WeakMap([[root, new Set([fragment.name])]]), types: new Set(), needs: [], ids: new Map(), idOf: new WeakMap() };
  collect(context, fragment.set, root, [fragment.name], fragment.file, []);
  const value: Value = { kind: 'object', fields: root, list: 0 };
  let code = `mock<${fragment.on}>(${print(value, '')}${scalarsOf(value)})`;
  // In the lists, Maps, Sets and records the parameter holds it in (`new Map([['key', [mock<Todo>({ ... })]]])`).
  if (boxes) for (const box of [...boxes].reverse()) code = box.replace('$', () => code);
  else for (let level = 0; level < list; level++) code = `[${code}]`;
  // A component that takes the signal of its data (a live query's `data`) gets it in a signal of @preact/signals.
  const signal = compiler.analyze(fragment.file)?.takesSignal(fragment);
  return { code: signal ? `signal(${code})` : code, types: [...context.types].sort(), needs: context.needs };
}

/** The `mock()` option that says which values are custom scalars' (see `scalarPaths`), or nothing. */
function scalarsOf(value: Value): string {
  const scalars = scalarPaths(value, []);
  return scalars.length ? `, { scalars: [${scalars.map(quote).join(', ')}] }` : '';
}

/** The paths of field names (lists left out) to each custom scalar's value that `mock()` would otherwise take for schema data. */
function scalarPaths(value: Value, path: readonly string[]): string[] {
  if (value.kind === 'leaf') return value.scalar && /^[[{]/.test(value.text) ? [path.join('.')] : [];
  return [...value.fields].flatMap(([key, field]) => scalarPaths(field, [...path, key]));
}

/**
 * The object type a value of `type` is printed as: itself, or for an interface or union
 * the one asked for, the first the component narrows to, or the first by name. The
 * first it narrows to is the type of the first read under a narrowing, in the source:
 * a read of its own, or a child it hands the narrowed value to.
 */
function chooseType(context: Collecting, set: SelectionSet, file: string): string {
  const { schema } = context.compiler;
  const possible = schema.possibleTypes(set.type);
  if (!schema.isAbstract(set.type) || !possible.length) return set.type;
  for (const type of possible) context.types.add(type);
  const asked = context.options.type;
  if (asked !== undefined && possible.includes(asked)) return asked;
  return firstNarrowing(context, set, file, possible, []) ?? possible[0]!;
}

/**
 * The type of the first read under a narrowing of an abstract value, by position in
 * the file of its selection set; a child handed the value as it is (a fragment of the
 * same type) counts where it is spread, with the first type it narrows to itself.
 */
function firstNarrowing(context: Collecting, set: SelectionSet, file: string, possible: readonly string[], ancestors: readonly string[]): string | undefined {
  const { schema } = context.compiler;
  const firstReads = context.compiler.analyze(file)?.firstReads();
  const candidates: { type: string; at: number }[] = [];
  const narrowing = (on: string) => {
    const types = schema.possibleTypes(on);
    // A condition every possible type meets (an interface they all have) is no narrowing.
    return types.length && possible.every((type) => types.includes(type)) ? undefined : possible.find((type) => types.includes(type) || type === on);
  };
  for (const [condition, inline] of set.inline) {
    const narrowed = narrowing(condition);
    if (narrowed) candidates.push({ type: narrowed, at: firstReads ? firstReadIn(inline, firstReads) : Infinity });
  }
  for (const spread of set.spreads.values()) {
    if (ancestors.includes(spread.name)) continue;
    const fragment = context.compiler.analyze(spread.file)?.fragments.get(spread.name);
    if (!fragment) continue;
    const narrowed = narrowing(fragment.on) ?? firstNarrowing(context, fragment.set, spread.file, possible, [...ancestors, spread.name]);
    if (narrowed) candidates.push({ type: narrowed, at: spread.start });
  }
  // Stable: without positions, the order the narrowings were added in.
  candidates.sort((a, b) => a.at - b.at);
  return candidates[0]?.type;
}

/** The first read that adds a field to a selection set or to one inside it. */
function firstReadIn(set: SelectionSet, firstReads: ReadonlyMap<SelectionSet, number>): number {
  let first = firstReads.get(set) ?? Infinity;
  for (const field of set.fields.values()) if (field.set) first = Math.min(first, firstReadIn(field.set, firstReads));
  for (const inline of set.inline.values()) first = Math.min(first, firstReadIn(inline, firstReads));
  for (const spread of set.spreads.values()) first = Math.min(first, spread.start);
  return first;
}

/** Whether selections on `condition` (an inline fragment, a spread fragment's type) apply to a value of object type `type`. */
const applies = (context: Collecting, condition: string, type: string) =>
  condition === type || context.compiler.schema.possibleTypes(condition).includes(type);

function collect(context: Collecting, set: SelectionSet, into: Map<string, Value>, ancestors: readonly string[], file: string, path: readonly string[]): void {
  const { schema } = context.compiler;
  let type = context.typeOf.get(into);
  if (type === undefined) {
    type = chooseType(context, set, file);
    context.typeOf.set(into, type);
    // A value of an interface or union says which type it is, and the fixture is that type.
    if (schema.isAbstract(set.type)) into.set('__typename', typename(context, set.type, type));
  }
  for (const field of set.fields.values()) {
    if (field.name === '__typename') {
      if (!into.has('__typename')) into.set('__typename', typename(context, set.type, type));
      continue;
    }
    const definition = schema.field(set.type, field.name) ?? schema.field(type, field.name);
    if (!definition) continue;
    const list = depth(definition.type);
    if (field.set) {
      const existing = into.get(field.name);
      const fields = existing?.kind === 'object' ? existing.fields : new Map<string, Value>();
      collect(context, field.set, fields, ancestors, file, [...path, field.name]);
      into.set(field.name, { kind: 'object', fields, list });
    } else if (!into.has(field.name)) {
      const value = keyPlaceholder(context, into, type, field.name, definition.type) ?? placeholder(context.compiler, field.name, definition.type);
      if (value.needs) context.needs.push(`${[...path, field.name].join('.')}: ${value.needs}`);
      into.set(field.name, { kind: 'leaf', text: value.text, list, ...(value.scalar ? { scalar: true as const } : {}) });
    }
  }
  // Only the inline fragments of the type printed: `... on User` is not read on a Todo.
  for (const [condition, inline] of set.inline) if (applies(context, condition, type)) collect(context, inline, into, ancestors, file, path);
  for (const spread of set.spreads.values()) {
    const seen = context.spread.get(into) ?? new Set<string>();
    context.spread.set(into, seen);
    // A fragment does not spread itself (TACTIQL2002); the ancestors keep a broken one finite.
    if (seen.has(spread.name) || ancestors.includes(spread.name)) continue;
    const fragment = context.compiler.analyze(spread.file)?.fragments.get(spread.name);
    if (!fragment || !applies(context, fragment.on, type)) continue;
    seen.add(spread.name);
    collect(context, fragment.set, into, [...ancestors, spread.name], spread.file, path);
  }
}

/** `__typename` of a value of `declared` printed as `type`, naming the types it could be instead. */
function typename(context: Collecting, declared: string, type: string): Value {
  const others = context.compiler.schema.possibleTypes(declared).filter((other) => other !== type);
  const hint = !others.length ? '' : others.length === 1 ? ` /* or ${others[0]}: --type ${others[0]} */` : ` /* or ${others.join(', ')}: --type <Name> */`;
  return { kind: 'leaf', text: quote(type) + hint, list: 0 };
}

/**
 * The value of an object's key field (an `ID`, an `Int` named `id`, or a `String`, `Int` or
 * `Float` the config's `keys` names for the type): a number per object, counted per type, so
 * that no two objects of a type share a key and a normalized cache (Graphcache) keeps them
 * apart (`'nameWithOwner 1'` for a string). Undefined for another field.
 */
function keyPlaceholder(context: Collecting, into: Map<string, Value>, type: string, name: string, fieldType: GraphQLOutputType): { text: string; needs?: undefined; scalar?: undefined } | undefined {
  const named = getNamedType(fieldType);
  if (getNullableType(fieldType) !== named) return undefined;
  const configured = Object.hasOwn(context.compiler.config.keys, type) && context.compiler.keyFieldsOf(type).includes(name);
  const key = named.name === 'ID' || ((named.name === 'Int' || named.name === 'Float') && (name === 'id' || name === '_id')) ||
    (configured && ['String', 'Int', 'Float'].includes(named.name));
  if (!key) return undefined;
  let number = context.idOf.get(into);
  if (number === undefined) {
    number = (context.ids.get(type) ?? 0) + 1;
    context.ids.set(type, number);
    context.idOf.set(into, number);
  }
  return { text: named.name === 'ID' ? quote(String(number)) : named.name === 'String' ? quote(`${name} ${number}`) : String(number) };
}

/** How many lists a field's type is wrapped in. */
function depth(type: GraphQLOutputType): number {
  let count = 0;
  for (let inner = getNullableType(type); isListType(inner); inner = getNullableType(inner.ofType)) count++;
  return count;
}

/**
 * A value of a scalar or enum field: its name for a string, `'1'` for an id, the first
 * value of an enum, and for a custom scalar a value of the type it is configured as.
 * `needs` when that type has no value to write here and the field cannot be null.
 */
function placeholder(compiler: Compiler, name: string, type: GraphQLOutputType): { text: string; scalar?: true; needs?: string } {
  const named = getNamedType(type);
  if (isEnumType(named)) return { text: quote(named.getValues()[0]?.name ?? '') };
  switch (named.name) {
    case 'String':
      return { text: quote(name) };
    case 'ID':
      return { text: quote('1') };
    case 'Int':
    case 'Float':
      return { text: '0' };
    case 'Boolean':
      return { text: 'false' };
  }
  const configured = Object.hasOwn(compiler.config.scalars, named.name) ? compiler.config.scalars[named.name]! : 'unknown';
  const text = scalarPlaceholder(configured, named.name, name);
  if (text !== undefined) return { text, scalar: true };
  if (!isNonNullType(type)) return { text: 'null' };
  return { text: `undefined as never /* a ${named.name}: provide one */`, needs: `a ${named.name}, configured as ${configured}` };
}

/**
 * A value of the TypeScript type a custom scalar is configured as (`scalars` in the
 * config): `''`-like strings (an ISO date for a scalar named like a date or time), `0`,
 * `false`, a literal of a union of them (the first member), a list of one element, an
 * object literal with a value for each member it must have, `new Date()`, `new URL(...)`,
 * an empty `Map` or `Set`. Undefined for a type that has no value to write here (a class
 * or another named type of the project, say).
 */
export function scalarPlaceholder(configured: string, scalar: string, field: string, depth = 0): string | undefined {
  let text = configured.trim();
  if (depth > 8) return undefined;
  while (/^\(.*\)$/s.test(text) && balanced(text.slice(1, -1))) text = text.slice(1, -1).trim();
  const first = splitUnion(text).find((member) => member !== 'null' && member !== 'undefined') ?? text;
  if (first !== text) return scalarPlaceholder(first, scalar, field, depth + 1);
  if (/^(['"]).*\1$/.test(text) || /^-?\d+(\.\d+)?n?$/.test(text) || text === 'true' || text === 'false') return text.startsWith('"') ? quote(JSON.parse(text) as string) : text;
  if (text === 'null' || text === 'undefined') return text;
  if (text === 'string' || text === 'String') return /date|time|stamp|instant/i.test(scalar) ? quote('2024-01-01T00:00:00.000Z') : quote(field);
  if (text === 'number' || text === 'Number') return '0';
  if (text === 'bigint' || text === 'BigInt') return '0n';
  if (text === 'boolean' || text === 'Boolean') return 'false';
  if (text === 'Date') return 'new Date()';
  if (text === 'URL') return "new URL('https://example.com/')";
  if (text === 'RegExp') return "new RegExp('')";
  if (/^(Readonly)?Map<.*>$/s.test(text) || text === 'Map') return 'new Map()';
  if (/^(Readonly)?Set<.*>$/s.test(text) || text === 'Set') return 'new Set()';
  const element = /^(?:readonly\s+)?(.+)\[\]$/s.exec(text)?.[1] ?? /^(?:Readonly)?Array<(.+)>$/s.exec(text)?.[1];
  if (element !== undefined && balanced(element)) {
    const item = scalarPlaceholder(element, scalar, field, depth + 1);
    return item === undefined ? '[]' : `[${item}]`;
  }
  const tuple = /^(?:readonly\s+)?\[(.*)\]$/s.exec(text)?.[1];
  if (tuple !== undefined && balanced(tuple)) {
    const items = splitTop(tuple, ',').filter((item) => !/\?$/.test(item) && !item.startsWith('...'));
    const values = items.map((item) => scalarPlaceholder(item.replace(/^\w+\s*:\s*/, ''), scalar, field, depth + 1));
    return values.every((value) => value !== undefined) ? `[${values.join(', ')}]` : undefined;
  }
  if (text === 'unknown' || text === 'any' || text === 'object' || text === '{}' || /^Record</.test(text)) return '{}';
  if (/^\{.*\}$/s.test(text) && balanced(text.slice(1, -1))) return objectPlaceholder(text.slice(1, -1), scalar, depth);
  return undefined;
}

/** An object literal for the members of an object type literal: optional members and index signatures left out. */
function objectPlaceholder(body: string, scalar: string, depth: number): string | undefined {
  const entries: string[] = [];
  for (const member of splitTop(body, ';,\n')) {
    const match = /^(?:readonly\s+)?(['"]?)([\w$-]+)\1\s*(\?)?\s*:\s*(.+)$/s.exec(member);
    if (!match) {
      // An index signature holds no member that must be there; a method cannot be written here.
      if (/^(?:readonly\s+)?\[/.test(member)) continue;
      return undefined;
    }
    const [, quoteMark, key, optional, type] = match;
    if (optional) continue;
    const value = scalarPlaceholder(type!, scalar, key!, depth + 1);
    if (value === undefined) return undefined;
    entries.push(`${quoteMark || !/^[A-Za-z_$][\w$]*$/.test(key!) ? quote(key!) : key}: ${value}`);
  }
  return entries.length ? `{ ${entries.join(', ')} }` : '{}';
}

/** Whether brackets and quotes in a piece of a type are balanced: `{ a: 1 } | { b: 2 }` stripped of its outer braces is not. */
function balanced(text: string): boolean {
  let depth = 0;
  let quoteChar = '';
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quoteChar) {
      if (char === quoteChar && text[index - 1] !== '\\') quoteChar = '';
    } else if (char === '"' || char === "'") quoteChar = char;
    else if ('<([{'.includes(char)) depth++;
    else if ('>)]}'.includes(char) && --depth < 0) return false;
  }
  return depth === 0 && !quoteChar;
}

/** The pieces of a type between separators at the top level (outside brackets and quotes). */
function splitTop(text: string, separators: string): string[] {
  const pieces: string[] = [];
  let depth = 0;
  let quoteChar = '';
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quoteChar) {
      if (char === quoteChar && text[index - 1] !== '\\') quoteChar = '';
    } else if (char === '"' || char === "'") quoteChar = char;
    else if ('<([{'.includes(char)) depth++;
    else if ('>)]}'.includes(char) && !(char === '>' && text[index - 1] === '=')) depth--;
    else if (separators.includes(char) && depth === 0) {
      pieces.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  pieces.push(text.slice(start).trim());
  return pieces.filter(Boolean);
}

/** The members of a top-level union type, `'a' | 'b'` → [`'a'`, `'b'`]; one member for anything else. */
function splitUnion(text: string): string[] {
  const members: string[] = [];
  let depth = 0;
  let quoteChar = '';
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quoteChar) {
      if (char === quoteChar && text[index - 1] !== '\\') quoteChar = '';
    } else if (char === '"' || char === "'") quoteChar = char;
    else if ('<([{'.includes(char)) depth++;
    else if ('>)]}'.includes(char)) depth--;
    else if (char === '|' && depth === 0) {
      members.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  members.push(text.slice(start).trim());
  return members.filter(Boolean);
}

const quote = (text: string) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/**
 * Prints a value, on one line when it fits in 100 columns, else a field per line. An object
 * with `args` is a function of them (see `printFunction`); a field named as an argument of
 * that function (`id`) takes its value, so each id asked for is answered with its own object.
 */
function print(value: Value, indent: string, echo: ReadonlySet<string> = new Set()): string {
  if (value.kind === 'object' && value.args) return printFunction(value, value.args, indent);
  if (value.kind === 'mock') {
    // A list of one item, read like each item of the list.
    const inner: Value = { kind: 'object', fields: value.fields, list: value.list };
    return `mock<${value.on}${value.list ? '[]' : ''}>(${print(inner, indent)}${scalarsOf(inner)})`;
  }
  let text: string;
  if (value.kind === 'leaf') text = value.text;
  else {
    const entries = [...value.fields].map(([key, field]) => [key, field] as const);
    const entry = (key: string, field: Value, at: string) =>
      echo.has(key) && field.kind === 'leaf' && !field.list ? key : `${key}: ${print(field, at)}`;
    const comments = entries.map(([key, field]) => (field.kind === 'object' && field.args ? perValue(key, field, field.args) : undefined));
    if (!entries.length) text = '{}';
    else {
      const inline = `{ ${entries.map(([key, field]) => entry(key, field, indent)).join(', ')} }`;
      text = inline.length + indent.length <= 100 && !inline.includes('\n') && !comments.some(Boolean)
        ? inline
        : `{\n${entries.map(([key, field], index) => `${comments[index] ? `${indent}  ${comments[index]}\n` : ''}${indent}  ${entry(key, field, `${indent}  `)},`).join('\n')}\n${indent}}`;
    }
  }
  for (let level = 0; level < value.list; level++) text = `[${text}]`;
  return text;
}

/**
 * A field selected with arguments the operation sends as variables, as a function of them:
 * `({ id }) => ({ id, ... })`. A feed's page field ends: its first page (the page function's
 * default) has the rows, with `hasNextPage: true`, and every later page has none, its
 * `hasNextPage` false and its `next`/`endCursor` null, so "load more" ends after one page. A
 * feed read from its end (`{ previous }`) ends the same way through `hasPreviousPage` and
 * `startCursor`: page one is the newest, and `loadPrevious()` gets an empty page that has none before it.
 */
function printFunction(value: Value & { kind: 'object' }, args: FieldArgs, indent: string): string {
  const plain: Value = { kind: 'object', fields: value.fields, list: value.list };
  const echo = new Set(value.list ? [] : [...args.required].filter((name) => name !== args.page?.arg && value.fields.get(name)?.kind === 'leaf'));
  const used = [...args.params.keys()].filter((name) => name === args.page?.arg || echo.has(name));
  const head = `({ ${(used.length ? used : [...args.params.keys()]).join(', ')} }) =>`;
  if (!args.page) {
    const body = print(plain, indent, echo);
    return `${head} ${body.startsWith('{') ? `(${body})` : body}`;
  }
  const { path, also, first } = args.page;
  // A later page is any value but the first page's: compared with it, not by truthiness (a
  // 1-based `page = 1`, an `offset = 10` or an `after = 'start'` is truthy on page one too).
  // A first value the test cannot name (a constant of the module, an expression) is said in a comment.
  const absent = first === undefined || first === 'null' || first === 'undefined';
  const literal = !absent && /^(-?\d+(\.\d+)?|'[^'\\]*'|"[^"\\]*"|true|false)$/.test(first);
  const later = literal ? `${path} != null && ${path} !== ${first}` : `${path} != null`;
  const next = literal && /^\d+$/.test(first) ? String(Number(first) + 1) : undefined;
  const firstPage = print(pageOf(plain, 'first', next), indent, echo);
  const lastPage = print(pageOf(plain, 'last'), indent, echo);
  // The page function writes one value into each: testing one tests them all.
  const notes = [
    ...(also.length ? [`the page is ${path} (${also.join(', ')} the same value)`] : []),
    ...(!absent && !literal ? [`page one sends ${first}: compare ${path} with its value`] : []),
  ];
  const note = notes.length ? `/* ${notes.join('; ')} */ ` : '';
  return `${head} ${note}(${later} ? ${lastPage} : ${firstPage})`;
}

/** A feed's first page (more after it, or before it) or its last (no rows, nothing past it), read off the fixture's value. */
function pageOf(value: Value, which: 'first' | 'last', next?: string): Value {
  if (which === 'last' && value.list) return { kind: 'leaf', text: '[]', list: 0 };
  if (value.kind === 'leaf') {
    return value;
  }
  const fields = new Map<string, Value>();
  for (const [key, field] of value.fields) {
    // The count of every page's rows, as a page function may read it (`skip + 12 < page.totalItems`):
    // the one row page one prints, so the pages the fixture prints are all there are.
    if (field.kind === 'leaf' && !field.list && /^\d+$/.test(field.text) && /^(total|count|totalCount|totalItems|totalResults|totalSize)$/i.test(key)) fields.set(key, { ...field, text: '1' });
    else if (field.kind === 'leaf' && field.boolean && /^has(Next|More|Previous)/i.test(key)) fields.set(key, { ...field, text: which === 'first' ? 'true' : 'false' });
    else if (field.kind === 'leaf' && /^(next|nextPage|nextCursor|endCursor|previous|previousPage|previousCursor|startCursor)$/i.test(key) && !field.list) {
      fields.set(key, which === 'last' && field.nullable ? { ...field, text: 'null' } : next !== undefined && /^(next|previous)/i.test(key) && !/^'/.test(field.text) ? { ...field, text: next } : field);
    } else if (field.kind === 'object' && !field.args) fields.set(key, pageOf(field, which, next));
    else fields.set(key, field);
  }
  return { ...value, fields };
}

/** The line above a field printed as a function: how to answer per value of its first argument that is not a page's. */
function perValue(key: string, value: Value & { kind: 'object' }, args: FieldArgs): string | undefined {
  const [name, test] = [...args.params].find(([param]) => param !== args.page?.arg) ?? [];
  if (!name) return undefined;
  const other = value.list ? '[]' : value.nullable ? 'null' : '{ ... }';
  return `// one answer for every ${name}; per value: ${key}: ({ ${name} }) => (${test} ? ${value.list ? '[{ ... }]' : '{ ... }'} : ${other})`;
}

/**
 * The arguments of a field the operation sends as variables (`todo(id: $id)`, a variable
 * inside an input object too), added to those another operation sends to the same field.
 */
function argumentsOf(
  context: Collecting,
  definitions: readonly GraphQLArgument[],
  nodes: readonly ArgumentNode[],
  before: FieldArgs | undefined,
): FieldArgs | undefined {
  const params = new Map(before?.params);
  const required = new Set(before?.required);
  let page = before?.page;
  const variablesIn = (node: ValueNode): string[] =>
    node.kind === Kind.VARIABLE ? [node.name.value]
      : node.kind === Kind.OBJECT ? node.fields.flatMap((field) => variablesIn(field.value))
        : node.kind === Kind.LIST ? node.values.flatMap(variablesIn) : [];
  for (const definition of definitions) {
    const node = nodes.find((candidate) => candidate.name.value === definition.name);
    const variables = node ? variablesIn(node.value) : [];
    if (!variables.length) continue;
    const paged = variables.find((variable) => context.pageVariables?.has(variable));
    if (paged !== undefined && node) {
      const path = pathTo(node.value, definition.type, paged, definition.name);
      if (!page) page = { arg: definition.name, path: path ?? definition.name, also: [], first: context.pageVariables!.get(paged) };
      else if (path && path !== page.path && !page.also.includes(path)) page = { ...page, also: [...page.also, path] };
    }
    if (!params.has(definition.name)) params.set(definition.name, sampleTest(definition.name, definition.type));
    if (isNonNullType(definition.type) && node?.value.kind === Kind.VARIABLE) required.add(definition.name);
  }
  if (!params.size) return undefined;
  // In the schema's order, whichever operation sent them.
  const order = definitions.map((definition) => definition.name);
  const sorted = new Map([...params].sort(([a], [b]) => order.indexOf(a) - order.indexOf(b)));
  return { params: sorted, required, ...(page ? { page } : {}) };
}

/**
 * Where an argument's value holds a variable, as a test of the argument reads it: the argument
 * itself, `input.skip`, `options?.skip` (the argument may be null), `where?.and?.[0]?.cursor`.
 */
function pathTo(node: ValueNode, type: GraphQLInputType, variable: string, at: string): string | undefined {
  if (node.kind === Kind.VARIABLE) return node.name.value === variable ? at : undefined;
  const step = isNonNullType(type) ? '.' : '?.';
  const nullable = getNullableType(type);
  if (node.kind === Kind.OBJECT && isInputObjectType(nullable)) {
    for (const field of node.fields) {
      const definition = nullable.getFields()[field.name.value];
      const found = definition && pathTo(field.value, definition.type, variable, `${at}${step}${field.name.value}`);
      if (found) return found;
    }
  }
  if (node.kind === Kind.LIST && isListType(nullable)) {
    for (const [index, item] of node.values.entries()) {
      const found = pathTo(item, nullable.ofType, variable, `${at}${step === '.' ? '' : '?.'}[${index}]`);
      if (found) return found;
    }
  }
  return undefined;
}

/** A test of an argument against a sample value of its type: `id === '2'`, `filter?.name === 'name'`. */
function sampleTest(name: string, type: GraphQLInputType, depth = 0): string {
  const named = getNamedType(type);
  if (isEnumType(named)) return `${name} === ${quote(named.getValues()[1]?.name ?? named.getValues()[0]?.name ?? '')}`;
  if (isInputObjectType(named)) {
    const fields = Object.values(named.getFields()).filter((candidate) => !isListType(getNullableType(candidate.type)));
    const field = depth < 2 ? fields.find((candidate) => !isInputObjectType(getNamedType(candidate.type))) : undefined;
    return field ? sampleTest(`${name}?.${field.name}`, field.type, depth + 1) : `${name} !== undefined`;
  }
  if (isListType(getNullableType(type))) return `${name}?.length`;
  switch (named.name) {
    case 'ID':
      return `${name} === '2'`;
    case 'Int':
    case 'Float':
      return `${name} === 2`;
    case 'Boolean':
      return `${name} === true`;
    case 'String':
      return `${name} === ${quote(name.replace(/^.*\?\./, ''))}`;
  }
  return `${name} !== undefined`;
}

/**
 * The variables a feed's page function changes in a pages operation (`$after` of
 * `(query, after = null) => query.todoPages({ first: 2, after })`), each with its first page's
 * value: the default the page function gives its parameter, as written. Read off the call's
 * text: a hint, not a proof.
 */
function pageVariables(compiler: Compiler, operation: OperationIR): Map<string, string | undefined> {
  const analysis = compiler.analyze(operation.file);
  if (!analysis?.isFeed(operation)) return new Map();
  const paged = operation.variables.filter((variable) => /\$tactiql_(param\b|p_)/.test(variable.expr));
  const text = analysis.sourceText.slice(operation.start, operation.end);
  const first = /\(\s*[\w$]+\s*,\s*[\w$]+\s*(?::[^=()]*?)?=\s*([^,()]+?)\s*\)\s*=>/.exec(text)?.[1];
  return new Map(paged.map((variable) => [variable.name.replace(/^\$/, ''), first]));
}

/** `print --fixture` of a function that starts queries: the `mockClient()` call to render it on. */
export interface ScreenFixture {
  component: string;
  file: string;
  /** `mockClient({ query: { ... }, mutation: { ... }, subscription: { ... } })`, from the generated `graphql.testing.ts`. */
  code: string;
  /** The operations the fixture answers: the function's and those started below it. */
  operations: string[];
  needs?: string[];
  types?: string[];
  /** Other modules with a screen of this name: name the module to print one of them. */
  others?: string[];
  /**
   * The module-level `connect(client)` calls of the modules whose operations the screen starts
   * (a definition run by a live query or a preload runs on that api, whatever Provider is
   * above): the api, the client's name, the module that declares the client, and what holds
   * it: a `signal`, which a test sets to the fixture client (`client.value = mockClient(fixture)`);
   * a `computed`, which a test cannot set; a `value`, made once.
   */
  clients?: { file: string; api: string; client: string; declaredIn: string; holds: 'signal' | 'computed' | 'value' }[];
  /**
   * The props the screen must be given (`<CharacterList filter={...} />`): each with its type,
   * a value of it to start from (none where the compiler has none to write), and the
   * variables of its operations it becomes (`$filter of CharacterList_feedPagesQuery`), which
   * the fixture answers whatever their value.
   */
  props?: { name: string; type: string; value?: string; variables?: string[] }[];
}

/** `const api = connect(client)` at the top level of a module. */
const MODULE_CONNECT = /^(?:export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*connect\(\s*([A-Za-z_$][\w$]*)\s*\)/gm;

/** The module a relative import names, among the project's files. */
function importedModule(compiler: Compiler, from: string, specifier: string): string | undefined {
  if (!specifier.startsWith('.')) return undefined;
  const base = resolve(dirname(from), specifier);
  for (const candidate of [base, ...['.ts', '.tsx', '.mts', '.js', '.jsx'].map((ext) => base + ext), ...['/index.ts', '/index.tsx'].map((ext) => base + ext)]) {
    if (existsSync(candidate) && compiler.analyze(candidate)) return candidate;
  }
  return undefined;
}

/** Where a module's binding is declared: this module, or the module it imports it from (one step), with the name it has there. */
function declarationOf(compiler: Compiler, file: string, name: string): { file: string; name: string } {
  const text = compiler.analyze(file)?.sourceText ?? '';
  for (const match of text.matchAll(/import\s*(?:type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
    for (const part of match[1]!.split(',')) {
      const [imported, local] = part.trim().split(/\s+as\s+/);
      if ((local ?? imported)?.trim() !== name) continue;
      const module = importedModule(compiler, file, match[2]!);
      if (module) return { file: module, name: imported!.trim() };
    }
  }
  return { file, name };
}

/** The module-level `connect(client)` calls of these modules (see `ScreenFixture.clients`). Read off their text: a hint, not a proof. */
function moduleClients(compiler: Compiler, files: readonly string[]): NonNullable<ScreenFixture['clients']> {
  const out: NonNullable<ScreenFixture['clients']> = [];
  for (const file of new Set(files)) {
    const text = compiler.analyze(file)?.sourceText ?? '';
    for (const match of text.matchAll(MODULE_CONNECT)) {
      const declared = declarationOf(compiler, file, match[2]!);
      const there = compiler.analyze(declared.file)?.sourceText ?? '';
      const made = new RegExp(`(?:const|let)\\s+${declared.name}\\b[^=\\n]*=\\s*(signal|computed)\\s*[<(]`).exec(there)?.[1];
      out.push({ file, api: match[1]!, client: match[2]!, declaredIn: declared.file, holds: made === 'signal' || made === 'computed' ? made : 'value' });
    }
  }
  return out;
}

export interface ScreenFixtureOptions extends FixtureOptions {
  /** The modules to look for the function in (another module's function of the same name is a different screen); every module when absent. */
  files?: readonly string[] | undefined;
}

/**
 * The fixture of a screen: the smallest roots that answer every operation the function
 * starts and every one started below it, in the functions it renders or calls (components,
 * hooks, definitions it runs, mutations its handlers send), as one `mockClient({ ... })`
 * call. Read off the documents the operations send, so it has what the mock client will
 * select: each field by its name
 * (a plain value answers every alias and argument), lists of one, the placeholders of
 * `mock()` fixtures; an interface or union as one of its types, with `__typename` and a
 * comment naming the others. A subscription's field yields one event. Undefined when the
 * function starts nothing, there or below.
 */
export function screenFixtureOf(compiler: Compiler, name: string, options: ScreenFixtureOptions = {}): ScreenFixture | undefined {
  if (options.files?.length) return screenFrom(compiler, name, options.files, options);
  // Each module's function of this name is a screen of its own: the first that starts a query, the others named.
  const screens = modulesNamingFunction(compiler, name).flatMap((file) => {
    if (!compiler.analyze(file)?.screenOf(name)) return [];
    const screen = screenFrom(compiler, name, [file], options);
    return screen ? [screen] : [];
  });
  const [first, ...others] = screens;
  return first && (others.length ? { ...first, others: others.map((screen) => screen.file) } : first);
}

function screenFrom(compiler: Compiler, name: string, starts: readonly string[], options: FixtureOptions): ScreenFixture | undefined {
  const queue: { file: string; name: string }[] = starts.map((file) => ({ file, name }));
  const seen = new Set<string>();
  const operations = new Map<string, OperationIR>();
  let file: string | undefined;
  for (let index = 0; index < queue.length; index++) {
    const entry = queue[index]!;
    const key = `${entry.file}#${entry.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const analysis = compiler.analyze(entry.file);
    const screen = analysis?.screenOf(entry.name);
    if (!screen) continue;
    if (index < starts.length) file ??= entry.file;
    for (const operation of screen.operations) operations.set(operation.name, operation);
    for (const reference of screen.references) {
      if (!reference.definition) {
        queue.push({ file: reference.file, name: reference.name });
        continue;
      }
      const operation = compiler.analyze(reference.file)?.operations.find((candidate) => candidate.definition === reference.name);
      if (operation) operations.set(operation.name, operation);
    }
  }
  // Queries, mutations and subscriptions; a nested feed's later pages are not asked for by rendering (page one rides in its parent).
  const started = [...operations.values()].filter((operation) => operation.operation !== 'query' || !operation.feed);
  if (!file || !started.length) return undefined;
  const roots = new Map<string, Map<string, Value>>();
  const context: Collecting = { compiler, options, typeOf: new WeakMap(), spread: new WeakMap(), types: new Set(), needs: [], ids: new Map(), idOf: new WeakMap() };
  for (const operation of started.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const document = parse(compiler.link(operation).document);
    const fragments = new Map(document.definitions.filter((definition) => definition.kind === Kind.FRAGMENT_DEFINITION).map((definition) => [definition.name.value, definition]));
    const definition = document.definitions.find((candidate) => candidate.kind === Kind.OPERATION_DEFINITION);
    const rootType = { query: compiler.schema.queryType, mutation: compiler.schema.mutationType, subscription: compiler.schema.subscriptionType }[operation.operation];
    if (!definition || !rootType) continue;
    const root = roots.get(operation.operation) ?? new Map<string, Value>();
    roots.set(operation.operation, root);
    context.pageVariables = pageVariables(compiler, operation);
    collectDocument(context, definition.selectionSet, rootType, root, fragments, []);
  }
  const top = new Map<string, Value>();
  const query = roots.get('query');
  if (query) top.set('query', { kind: 'object', fields: query, list: 0 });
  const mutation = roots.get('mutation');
  if (mutation) top.set('mutation', { kind: 'object', fields: mutation, list: 0 });
  const subscription = roots.get('subscription');
  if (subscription) {
    // Each subscription field yields one event, then waits: what a screen shows once one came in.
    const events = new Map<string, Value>();
    for (const [field, value] of subscription) events.set(field, { kind: 'leaf', text: `async function* () { yield ${print({ ...value, list: value.list }, '    ')}; }`, list: 0 });
    top.set('subscription', { kind: 'object', fields: events, list: 0 });
  }
  const clients = moduleClients(compiler, started.map((operation) => operation.file));
  const props = (compiler.analyze(file)?.propsOf(name) ?? []).map((prop) => {
    const variables = started.filter((operation) => operation.file === file).flatMap((operation) =>
      operation.variables.filter((variable) => mentions(variable.expr, prop.name)).map((variable) => `$${variable.name.replace(/^[$]/, '')} of ${operation.name}`));
    return { ...prop, ...(variables.length ? { variables } : {}) };
  });
  return {
    component: name,
    file,
    code: `mockClient(${print({ kind: 'object', fields: top, list: 0 }, '')})`,
    operations: started.map((operation) => operation.name),
    ...(context.needs.length ? { needs: context.needs } : {}),
    ...(context.types.size ? { types: [...context.types].sort() } : {}),
    ...(clients.length ? { clients } : {}),
    ...(props.length ? { props } : {}),
  };
}

/** Whether an expression reads a name: `filter`, `filter.name`, not `other.filter`. */
function mentions(expression: string, name: string): boolean {
  let at = expression.indexOf(name);
  while (at >= 0) {
    const before = expression[at - 1];
    const after = expression[at + name.length];
    if ((before === undefined || !/[\w$.]/.test(before)) && (after === undefined || !/[\w$]/.test(after))) return true;
    at = expression.indexOf(name, at + 1);
  }
  return false;
}

/** The object type a fixture's object of `declared` is printed as: itself, the one asked for, the first a type condition in the selection names. */
function chooseDocumentType(context: Collecting, declared: string, selections: readonly SelectionNode[], fragments: ReadonlyMap<string, FragmentDefinitionNode>): string {
  const { schema } = context.compiler;
  const possible = schema.possibleTypes(declared);
  if (!schema.isAbstract(declared) || !possible.length) return declared;
  for (const type of possible) context.types.add(type);
  const asked = context.options.type;
  if (asked !== undefined && possible.includes(asked)) return asked;
  const conditions = (nodes: readonly SelectionNode[], depth = 0): string[] => nodes.flatMap((node) => {
    if (node.kind === Kind.INLINE_FRAGMENT) return [...(node.typeCondition ? [node.typeCondition.name.value] : []), ...conditions(node.selectionSet.selections, depth + 1)];
    if (node.kind === Kind.FRAGMENT_SPREAD && depth < 8) {
      const fragment = fragments.get(node.name.value);
      return fragment ? [fragment.typeCondition.name.value, ...conditions(fragment.selectionSet.selections, depth + 1)] : [];
    }
    return [];
  });
  return conditions(selections).find((condition) => possible.includes(condition)) ?? possible[0]!;
}

function collectDocument(
  context: Collecting,
  set: SelectionSetNode,
  declared: string,
  into: Map<string, Value>,
  fragments: ReadonlyMap<string, FragmentDefinitionNode>,
  path: readonly string[],
): void {
  const { schema } = context.compiler;
  let type = context.typeOf.get(into);
  if (type === undefined) {
    type = chooseDocumentType(context, declared, set.selections, fragments);
    context.typeOf.set(into, type);
    if (schema.isAbstract(declared)) into.set('__typename', typename(context, declared, type));
  }
  const visited = new Set<string>();
  const walk = (selections: readonly SelectionNode[]) => {
    for (const node of selections) {
      if (node.kind === Kind.INLINE_FRAGMENT) {
        if (!node.typeCondition || applies(context, node.typeCondition.name.value, type)) walk(node.selectionSet.selections);
        continue;
      }
      if (node.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = fragments.get(node.name.value);
        if (fragment && !visited.has(fragment.name.value) && applies(context, fragment.typeCondition.name.value, type)) {
          visited.add(fragment.name.value);
          walk(fragment.selectionSet.selections);
        }
        continue;
      }
      const name = node.name.value;
      // The mock client writes `__typename` of a type that can be only one.
      if (name === '__typename') continue;
      const definition = schema.field(type, name);
      if (!definition) continue;
      const list = depth(definition.type);
      const nullable = !isNonNullType(definition.type);
      if (node.selectionSet) {
        const existing = into.get(name);
        const fields = existing?.kind === 'object' ? existing.fields : new Map<string, Value>();
        collectDocument(context, node.selectionSet, getNamedType(definition.type).name, fields, fragments, [...path, name]);
        const args = argumentsOf(context, definition.args, node.arguments ?? [], existing?.kind === 'object' ? existing.args : undefined);
        into.set(name, { kind: 'object', fields, list, ...(nullable ? { nullable } : {}), ...(args ? { args } : {}) });
      } else if (!into.has(name)) {
        const value = keyPlaceholder(context, into, type, name, definition.type) ?? placeholder(context.compiler, name, definition.type);
        if (value.needs) context.needs.push(`${[...path, name].join('.')}: ${value.needs}`);
        const boolean = getNamedType(definition.type).name === 'Boolean';
        into.set(name, { kind: 'leaf', text: value.text, list, ...(nullable ? { nullable } : {}), ...(boolean ? { boolean } : {}) });
      }
    }
  };
  walk(set.selections);
}
