import type { ArgValue, Argument, FieldNode, FragmentIR, OperationIR, SelectionSet } from './ir.ts';

export function printValue(value: ArgValue): string {
  switch (value.kind) {
    case 'constant':
      return value.text;
    case 'variable':
      return `$${value.name}`;
    case 'list':
      return `[${value.items.map(printValue).join(', ')}]`;
    case 'object':
      return `{${value.fields.map((field) => `${field.name}: ${printValue(field.value)}`).join(', ')}}`;
  }
}

/** Prints arguments including parentheses, or an empty string when there are none. */
export function printArguments(args: readonly Argument[]): string {
  return args.length ? `(${args.map((arg) => `${arg.name}: ${printValue(arg.value)}`).join(', ')})` : '';
}

const byKey = <T>(map: Map<string, T>): [string, T][] =>
  [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

function isEmpty(set: SelectionSet): boolean {
  if (set.fields.size || set.spreads.size) return false;
  for (const inline of set.inline.values()) if (!isEmpty(inline)) return false;
  return true;
}

export interface PrintOptions {
  /**
   * Fields to select on every selection set of a type, like `__typename`: `id` by
   * default, so normalized caches can identify objects.
   */
  keyFields?: ((type: string) => readonly string[]) | undefined;
  /** Print each field's `note` as a comment after it, for `nogql print`; never in a document that is sent. */
  notes?: boolean | undefined;
}

interface SetOptions {
  typename: boolean;
  include: string | undefined;
  /** Key fields the enclosing selection set already selects; undefined for an operation's root. */
  keys: readonly string[] | undefined;
  print: PrintOptions;
}

/**
 * The fields of a set with its key fields added. A key field is never conditional: the
 * object is identified whether or not the code reads it.
 */
function withKeys(set: SelectionSet, options: SetOptions): { fields: Map<string, FieldNode>; keys: readonly string[] } {
  const inherited = options.keys;
  if (!options.print.keyFields || inherited === undefined) return { fields: set.fields, keys: [] };
  const keys = options.print.keyFields(set.type);
  const missing = keys.filter((key) => !inherited.includes(key));
  if (!missing.length) return { fields: set.fields, keys };
  const fields = new Map(set.fields);
  for (const key of missing) {
    const existing = fields.get(key);
    if (!existing) fields.set(key, { key, name: key, args: [], set: undefined, cond: null });
    else if (existing.include !== undefined) fields.set(key, { ...existing, include: undefined });
  }
  return { fields, keys };
}

/**
 * Prints selections in a canonical order (fields, inline fragments, then spreads, each
 * sorted) so that the same set of reads always produces the same document and hash,
 * no matter in which order the code reads them.
 */
function printSelections(set: SelectionSet, indent: string, options: SetOptions): string {
  const lines: string[] = [];
  if (options.typename && !set.fields.has('__typename')) lines.push(`${indent}__typename`);
  const { fields, keys } = withKeys(set, options);

  for (const [key, field] of byKey(fields)) {
    let line = indent;
    const head = (key !== field.name ? `${key}: ` : '') + field.name;
    const args = field.args.map((arg) => `${arg.name}: ${printValue(arg.value)}`);
    // Past 80 characters (the field without its indentation), one argument per line, as
    // GraphQL's printer does, and urql's, which prints the document again before sending it.
    if (args.length && head.length + args.join(', ').length + 2 > 80) line += `${head}(\n${args.map((arg) => `${indent}  ${arg}`).join('\n')}\n${indent})`;
    else line += head + printArguments(field.args);
    // A parent that is already guarded by the same variable makes this directive redundant.
    const guarded = field.include !== undefined && field.include !== options.include;
    if (guarded) line += ` @include(if: $${field.include})`;
    const note = options.print.notes && field.note ? `  # ${field.note}` : '';
    if (field.set) {
      const inner = printSelections(field.set, indent + '  ', {
        typename: true,
        include: field.include ?? options.include,
        keys: [],
        print: options.print,
      });
      line += ` {${note}\n${inner}\n${indent}}`;
    } else {
      line += note;
    }
    lines.push(line);
  }

  for (const [type, inline] of byKey(set.inline)) {
    if (isEmpty(inline)) continue;
    // An inline fragment inherits the key fields its enclosing set selects; at an
    // operation's root there are none to add. `__typename` too, as urql adds it to every
    // selection set below the root: its formatting then leaves the document as it is.
    const inner = printSelections(inline, indent + '  ', {
      typename: true,
      include: options.include,
      keys: options.keys && keys,
      print: options.print,
    });
    lines.push(`${indent}... on ${type} {\n${inner}\n${indent}}`);
  }

  for (const [, spread] of byKey(set.spreads)) {
    const guarded = spread.include !== undefined && spread.include !== options.include;
    const args = spread.bindings ? printArguments(spread.bindings) : '';
    // `@include` before `@defer`, the order urql and graphql-js print and accept.
    const defer = spread.defer === undefined ? '' : ` @defer(label: ${JSON.stringify(spread.defer)})`;
    lines.push(`${indent}...${spread.name}${args}${guarded ? ` @include(if: $${spread.include})` : ''}${defer}`);
  }

  // GraphQL does not allow empty selection sets; `__typename` is always selectable.
  if (!lines.length) lines.push(`${indent}__typename`);
  return lines.join('\n');
}

export function printOperation(operation: OperationIR, options: PrintOptions = {}): string {
  const variables = operation.variables.length
    ? `(${operation.variables.map((v) => `$${v.name}: ${v.type}${v.default === undefined ? '' : ` = ${v.default}`}`).join(', ')})`
    : '';
  const body = printSelections(operation.set, '  ', { typename: false, include: undefined, keys: undefined, print: options });
  return `${operation.operation} ${operation.name}${variables} {\n${body}\n}`;
}

export function printFragment(fragment: FragmentIR, options: PrintOptions = {}): string {
  const body = printSelections(fragment.set, '  ', { typename: true, include: undefined, keys: [], print: options });
  // Fragment variable definitions (the fragment arguments RFC), only in native output.
  const variables = fragment.arguments.length
    ? `(${fragment.arguments.map((arg) => `$${arg.name}: ${arg.type}${arg.default ? ` = ${printValue(arg.default)}` : ''}`).join(', ')})`
    : '';
  return `fragment ${fragment.name}${variables} on ${fragment.on} {\n${body}\n}`;
}
