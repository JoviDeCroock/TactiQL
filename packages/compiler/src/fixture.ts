/**
 * `nogql print --fixture <Component>`: the smallest object a component that receives
 * schema data reads, as a `mock()` call to paste into a test. It has every field the
 * component's fragment selects, and those of the fragments it spreads (its children),
 * each with a placeholder value of its type; a field with arguments is written by its
 * name, which `mock()` answers whatever the arguments.
 */
import { getNamedType, getNullableType, isEnumType, isListType, type GraphQLOutputType } from 'graphql';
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
}

/** The fixtures of every fragment of the functions named `name` (a component has one per parameter that receives data). */
export function fixturesOf(compiler: Compiler, name: string): Fixture[] {
  const out: Fixture[] = [];
  for (const file of compiler.sourceFiles()) {
    const analysis = compiler.analyze(file);
    if (!analysis) continue;
    for (const fragment of analysis.fragments.values()) {
      if (fragment.consumer || analysis.ownerOf(fragment).function !== name) continue;
      out.push({ component: name, fragment: fragment.name, file: fragment.file, on: fragment.on, code: fixtureCode(compiler, fragment) });
    }
  }
  return out.sort((a, b) => (a.fragment < b.fragment ? -1 : a.fragment > b.fragment ? 1 : 0));
}

export function fixtureCode(compiler: Compiler, fragment: FragmentIR): string {
  const root = new Map<string, Value>();
  collect(compiler, fragment.set, root, new Set([fragment.name]));
  return `mock<${fragment.on}>(${print({ kind: 'object', fields: root, list: 0 }, '')})`;
}

function collect(compiler: Compiler, set: SelectionSet, into: Map<string, Value>, seen: Set<string>): void {
  const { schema } = compiler;
  // A value of an abstract type says which type it is; the first one the reads narrow to.
  if (schema.isAbstract(set.type) && !into.has('__typename')) {
    const narrowed = [...set.inline.keys()][0] ?? schema.possibleTypes(set.type)[0];
    if (narrowed) into.set('__typename', { kind: 'leaf', text: quote(narrowed), list: 0 });
  }
  for (const field of set.fields.values()) {
    if (field.name === '__typename') {
      into.set('__typename', { kind: 'leaf', text: quote(set.type), list: 0 });
      continue;
    }
    const definition = schema.field(set.type, field.name);
    if (!definition) continue;
    const list = depth(definition.type);
    if (field.set) {
      const existing = into.get(field.name);
      const fields = existing?.kind === 'object' ? existing.fields : new Map<string, Value>();
      collect(compiler, field.set, fields, seen);
      into.set(field.name, { kind: 'object', fields, list });
    } else if (!into.has(field.name)) {
      into.set(field.name, { kind: 'leaf', text: placeholder(field.name, definition.type), list });
    }
  }
  for (const inline of set.inline.values()) collect(compiler, inline, into, seen);
  for (const spread of set.spreads.values()) {
    if (seen.has(spread.name)) continue;
    seen.add(spread.name);
    const fragment = compiler.analyze(spread.file)?.fragments.get(spread.name);
    if (fragment) collect(compiler, fragment.set, into, seen);
  }
}

/** How many lists a field's type is wrapped in. */
function depth(type: GraphQLOutputType): number {
  let count = 0;
  for (let inner = getNullableType(type); isListType(inner); inner = getNullableType(inner.ofType)) count++;
  return count;
}

/** A value of a scalar or enum field: its name for a string, `'1'` for an id, the first value of an enum. */
function placeholder(name: string, type: GraphQLOutputType): string {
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
  return 'null'; // a custom scalar: whatever it is configured as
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
