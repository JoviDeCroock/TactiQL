/**
 * `nogql print --fixture <Component>`: the smallest object a component that receives
 * schema data reads, as a `mock()` call to paste into a test. It has every field the
 * component's fragment selects, and those of the fragments it spreads (its children),
 * each with a placeholder value of its type; a field with arguments is written by its
 * name, which `mock()` answers whatever the arguments.
 *
 * A value of an interface or union is printed as one of its object types, with the
 * fields that type gets: the first type the component narrows to, or the one asked for
 * (`--type User`). Its `__typename` says which, and a comment names the others.
 *
 * A function that reads a live query itself gets `mockLive(current, mock<Todo>({ ... }))`
 * with what it and the children it hands the data to read.
 */
import { getNamedType, getNullableType, isEnumType, isListType, isNonNullType, type GraphQLOutputType } from 'graphql';
import type { Compiler } from './compiler.ts';
import type { FragmentIR, SelectionSet } from './ir.ts';

/** A field of the fixture: a printed value, or an object of fields; in a list when `list`. */
type Value = { kind: 'leaf'; text: string; list: number } | { kind: 'object'; fields: Map<string, Value>; list: number };

export interface Fixture {
  /** The component (or function) that receives the data. */
  component: string;
  fragment: string;
  file: string;
  /** The schema type, which is the generated type of the same name. */
  on: string;
  /** `mock<Todo>({ ... })`. */
  code: string;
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
  for (const file of compiler.sourceFiles()) {
    const analysis = compiler.analyze(file);
    if (!analysis) continue;
    for (const fragment of analysis.fragments.values()) {
      if (analysis.ownerOf(fragment).function !== name) continue;
      // What the function reads of a live query itself: the call that puts the fixture in it.
      const live = fragment.consumer ? analysis.liveFixtureOf(fragment) : undefined;
      if (fragment.consumer && !live) continue;
      const { code, types } = printFixture(compiler, fragment, options, live);
      out.push({ component: name, fragment: fragment.name, file: fragment.file, on: fragment.on, code, ...(types.length ? { types } : {}) });
    }
  }
  return out.sort((a, b) => (a.fragment < b.fragment ? -1 : a.fragment > b.fragment ? 1 : 0));
}

export function fixtureCode(compiler: Compiler, fragment: FragmentIR, options: FixtureOptions = {}): string {
  return printFixture(compiler, fragment, options).code;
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
}

function printFixture(
  compiler: Compiler,
  fragment: FragmentIR,
  options: FixtureOptions,
  live?: { live: string; list: boolean },
): { code: string; types: string[] } {
  const root = new Map<string, Value>();
  const context: Collecting = { compiler, options, typeOf: new WeakMap(), spread: new WeakMap([[root, new Set([fragment.name])]]), types: new Set() };
  collect(context, fragment.set, root, [fragment.name]);
  if (live) {
    // A list of one item, read through the fragment like each item of the definition's list.
    const value = print({ kind: 'object', fields: root, list: live.list ? 1 : 0 }, '');
    return { code: `mockLive(${live.live}, mock<${fragment.on}${live.list ? '[]' : ''}>(${value}))`, types: [...context.types].sort() };
  }
  const code = `mock<${fragment.on}>(${print({ kind: 'object', fields: root, list: 0 }, '')})`;
  // A component that takes the signal of its data (a live query's `data`) gets it in a signal of @preact/signals.
  const signal = compiler.analyze(fragment.file)?.takesSignal(fragment);
  return { code: signal ? `signal(${code})` : code, types: [...context.types].sort() };
}

/** The object type a value of `type` is printed as: itself, or for an interface or union the one asked for, the first the reads narrow to, or the first by name. */
function chooseType(context: Collecting, set: SelectionSet): string {
  const { schema } = context.compiler;
  const possible = schema.possibleTypes(set.type);
  if (!schema.isAbstract(set.type) || !possible.length) return set.type;
  for (const type of possible) context.types.add(type);
  const asked = context.options.type;
  if (asked !== undefined && possible.includes(asked)) return asked;
  for (const condition of set.inline.keys()) {
    const narrowed = schema.possibleTypes(condition).find((type) => possible.includes(type));
    if (narrowed) return narrowed;
  }
  return possible[0]!;
}

/** Whether selections on `condition` (an inline fragment, a spread fragment's type) apply to a value of object type `type`. */
const applies = (context: Collecting, condition: string, type: string) =>
  condition === type || context.compiler.schema.possibleTypes(condition).includes(type);

function collect(context: Collecting, set: SelectionSet, into: Map<string, Value>, ancestors: readonly string[]): void {
  const { schema } = context.compiler;
  let type = context.typeOf.get(into);
  if (type === undefined) {
    type = chooseType(context, set);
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
      collect(context, field.set, fields, ancestors);
      into.set(field.name, { kind: 'object', fields, list });
    } else if (!into.has(field.name)) {
      into.set(field.name, { kind: 'leaf', text: placeholder(context.compiler, field.name, definition.type), list });
    }
  }
  // Only the inline fragments of the type printed: `... on User` is not read on a Todo.
  for (const [condition, inline] of set.inline) if (applies(context, condition, type)) collect(context, inline, into, ancestors);
  for (const spread of set.spreads.values()) {
    const seen = context.spread.get(into) ?? new Set<string>();
    context.spread.set(into, seen);
    // A fragment does not spread itself (NOGQL2002); the ancestors keep a broken one finite.
    if (seen.has(spread.name) || ancestors.includes(spread.name)) continue;
    const fragment = context.compiler.analyze(spread.file)?.fragments.get(spread.name);
    if (!fragment || !applies(context, fragment.on, type)) continue;
    seen.add(spread.name);
    collect(context, fragment.set, into, [...ancestors, spread.name]);
  }
}

/** `__typename` of a value of `declared` printed as `type`, naming the types it could be instead. */
function typename(context: Collecting, declared: string, type: string): Value {
  const others = context.compiler.schema.possibleTypes(declared).filter((other) => other !== type);
  const hint = !others.length ? '' : others.length === 1 ? ` /* or ${others[0]}: --type ${others[0]} */` : ` /* or ${others.join(', ')}: --type <Name> */`;
  return { kind: 'leaf', text: quote(type) + hint, list: 0 };
}

/** How many lists a field's type is wrapped in. */
function depth(type: GraphQLOutputType): number {
  let count = 0;
  for (let inner = getNullableType(type); isListType(inner); inner = getNullableType(inner.ofType)) count++;
  return count;
}

/** A value of a scalar or enum field: its name for a string, `'1'` for an id, the first value of an enum. */
function placeholder(compiler: Compiler, name: string, type: GraphQLOutputType): string {
  const named = getNamedType(type);
  if (isEnumType(named)) return quote(named.getValues()[0]?.name ?? '');
  switch (named.name) {
    case 'String':
      return quote(name);
    case 'ID':
      return quote('1');
    case 'Int':
    case 'Float':
      return '0';
    case 'Boolean':
      return 'false';
  }
  const configured = Object.hasOwn(compiler.config.scalars, named.name) ? compiler.config.scalars[named.name]! : 'unknown';
  return scalarPlaceholder(configured, named.name, name) ?? (isNonNullType(type) ? `{} as never /* a ${named.name}: ${configured} */` : 'null');
}

/**
 * A value of the TypeScript type a custom scalar is configured as (`scalars` in the
 * config): `''`-like strings (an ISO date for a scalar named like a date or time), `0`,
 * `false`, a literal of a union of them, `[]`, `{}`, `new Date(0)`. Undefined for a type
 * that has no value to write here (a named type of the project, say).
 */
export function scalarPlaceholder(configured: string, scalar: string, field: string): string | undefined {
  const text = configured.trim();
  const first = splitUnion(text).find((member) => member !== 'null' && member !== 'undefined') ?? text;
  if (first !== text) return scalarPlaceholder(first, scalar, field);
  if (/^(['"]).*\1$/.test(text) || /^-?\d+(\.\d+)?n?$/.test(text) || text === 'true' || text === 'false') return text.startsWith('"') ? quote(JSON.parse(text) as string) : text;
  if (text === 'string' || text === 'String') return /date|time|stamp|instant/i.test(scalar) ? quote('2024-01-01T00:00:00.000Z') : quote(field);
  if (text === 'number' || text === 'Number') return '0';
  if (text === 'bigint') return '0n';
  if (text === 'boolean' || text === 'Boolean') return 'false';
  if (text === 'Date') return 'new Date(0)';
  if (/\[\]$/.test(text) || /^(readonly\s+)?\[/.test(text) || /^(Readonly)?Array</.test(text)) return '[]';
  if (text === 'unknown' || text === 'any' || text === 'object' || text === '{}' || /^Record</.test(text) || /^\{/.test(text)) return '{}';
  return undefined;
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

/** Prints a value, on one line when it fits in 100 columns, else a field per line. */
function print(value: Value, indent: string): string {
  let text: string;
  if (value.kind === 'leaf') text = value.text;
  else {
    const entries = [...value.fields].map(([key, field]) => [key, field] as const);
    if (!entries.length) text = '{}';
    else {
      const inline = `{ ${entries.map(([key, field]) => `${key}: ${print(field, indent)}`).join(', ')} }`;
      text = inline.length + indent.length <= 100 && !inline.includes('\n')
        ? inline
        : `{\n${entries.map(([key, field]) => `${indent}  ${key}: ${print(field, `${indent}  `)},`).join('\n')}\n${indent}}`;
    }
  }
  for (let level = 0; level < value.list; level++) text = `[${text}]`;
  return text;
}
