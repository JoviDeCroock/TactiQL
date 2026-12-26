/**
 * Prints operations and fragments as GraphQL.
 */
import type { ArgValue, Argument, FieldNode, FragmentIR, OperationIR, SelectionSet } from '../ir.ts';
import { printDirectives, type DirectiveVariable, type OperationDirective } from '../schema/directives.ts';
import { Kind, print, type ArgumentNode, type DirectiveNode, type ValueNode, type VariableDefinitionNode } from 'graphql';

/**
 * GraphQL's printer on one line, for the output read line by line (the operations snapshot, `tactiql
 * why`): graphql-js wraps an argument list, an object or a list past 80 columns and prints a block
 * string over several lines; this never does. What fits on a line is printed as graphql-js prints it
 * (`{ a: 1 }`, `[1, 2]`), so a snapshot written before reads the same. A block string is printed as
 * an ordinary string, with its line breaks escaped.
 */
export function printInline(node: ValueNode | ArgumentNode | DirectiveNode | VariableDefinitionNode): string {
  switch (node.kind) {
    case Kind.ARGUMENT:
      return `${node.name.value}: ${printInline(node.value)}`;
    case Kind.DIRECTIVE:
      return `@${node.name.value}${node.arguments?.length ? `(${node.arguments.map(printInline).join(', ')})` : ''}`;
    case Kind.VARIABLE_DEFINITION:
      // Without its description (graphql 17), which graphql-js prints on a line of its own: the
      // compiler writes none into a document, and a snapshot names the variable, not what it is for.
      return `${print(node.variable)}: ${print(node.type)}${node.defaultValue ? ` = ${printInline(node.defaultValue)}` : ''}` +
        `${node.directives?.length ? ` ${node.directives.map(printInline).join(' ')}` : ''}`;
    case Kind.LIST:
      return `[${node.values.map(printInline).join(', ')}]`;
    case Kind.OBJECT:
      return `{ ${node.fields.map((field) => `${field.name.value}: ${printInline(field.value)}`).join(', ')} }`;
    case Kind.STRING:
      return print({ ...node, block: false });
    default:
      return print(node);
  }
}

/** An argument's value, as a document writes it. */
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

/** An argument's value in a message, as the code writes it: an enum value is a string there, and `variable` gives the code of a variable. */
export function codeValue(value: ArgValue, variable: (name: string) => string): string {
  switch (value.kind) {
    case 'constant':
      return /^[A-Za-z_]\w*$/.test(value.text) && !['true', 'false', 'null'].includes(value.text) ? `'${value.text}'` : value.text;
    case 'variable':
      return variable(value.name);
    case 'list':
      return `[${value.items.map((item) => codeValue(item, variable)).join(', ')}]`;
    case 'object':
      return `{ ${value.fields.map((field) => `${field.name}: ${codeValue(field.value, variable)}`).join(', ')} }`;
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
  /**
   * For an interface or union: the inline fragments that select the key fields of each type it
   * can be (`... on Bot { id }`), whatever the code narrows to. Empty for an object type.
   */
  keyFragments?: ((type: string) => readonly KeyFragment[]) | undefined;
  /** Print each field's `note` as a comment after it, for `tactiql print`; never in a document that is sent. */
  notes?: boolean | undefined;
  /**
   * The config's operation directives (see directives.ts): written on the operation, each
   * argument as one of `variables`, declared after the operation's own variables.
   */
  directives?: { readonly list: readonly OperationDirective[]; readonly variables: readonly DirectiveVariable[] } | undefined;
}

/** An inline fragment that selects key fields: `... on <on> { <keys> }`, for the object types `types`. */
export interface KeyFragment {
  on: string;
  keys: readonly string[];
  types: readonly string[];
}

interface SetOptions {
  typename: boolean;
  /** An inline fragment's set: the set it is in has added the keys of each type it can be already. */
  inline?: boolean;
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
 * The inline fragments of an interface or union set with the key fields of each type it can
 * be: an object that comes back as a type the code did not narrow to still has its key, so a
 * normalized cache stores it as itself (an `Actor` that is a `Bot`). The fragment on a type
 * the code narrowed to gets them from `withKeys`; the others are added, or merged into an
 * inline fragment on an interface the code wrote. Not in an inline fragment's set: the set it
 * is in covers each type already.
 */
function withKeyFragments(set: SelectionSet, options: SetOptions): Map<string, SelectionSet> {
  if (options.inline || options.keys === undefined || !options.print.keyFragments) return set.inline;
  const fragments = options.print.keyFragments(set.type);
  if (!fragments.length) return set.inline;
  let result: Map<string, SelectionSet> | undefined;
  for (const { on, keys, types } of fragments) {
    // A fragment the code wrote on each of the types selects their keys (`withKeys`); one it left empty is not printed.
    if (types.every((type) => { const inline = set.inline.get(type); return !!inline && !isEmpty(inline); })) continue;
    // Fields of the interface the set selects whatever the guards (`login` of an `Actor` keyed by it).
    if (keys.every((key) => { const field = set.fields.get(key); return !!field && !field.args.length && field.include === undefined; })) continue;
    result ??= new Map(set.inline);
    const inline = result.get(on);
    const fields = new Map(inline?.fields);
    for (const key of keys) {
      const existing = fields.get(key);
      if (!existing) fields.set(key, { key, name: key, args: [], set: undefined, cond: null });
      else if (existing.include !== undefined) fields.set(key, { ...existing, include: undefined });
    }
    result.set(on, { type: on, fields, inline: inline?.inline ?? new Map(), spreads: inline?.spreads ?? new Map() });
  }
  return result ?? set.inline;
}

/**
 * An inline fragment's set without the fields its enclosing set selects the same way: a field
 * without a selection under the same response key, with the same arguments and `@include`. The
 * enclosing set fetches it for every type it can be, so the fragment adds nothing by writing it
 * again (`... on Bot { __typename id }` where a `Node` selects `__typename id`, for each of 300
 * types). A field with a selection stays: what it selects below may differ by type.
 */
function withoutRepeats(inline: SelectionSet, fields: ReadonlyMap<string, FieldNode>): SelectionSet {
  let own: Map<string, FieldNode> | undefined;
  for (const [key, field] of inline.fields) {
    const same = fields.get(key);
    if (field.set || !same || same.set || same.name !== field.name || same.include !== field.include) continue;
    if (printArguments(same.args) !== printArguments(field.args)) continue;
    (own ??= new Map(inline.fields)).delete(key);
  }
  return own ? { ...inline, fields: own } : inline;
}

/**
 * Whether inline fragments print the fields they repeat (`TACTIQL_PRINT_REPEATS=1`): the documents
 * as they were, which the test that every document fetches what it did compares against.
 */
function printRepeats(): boolean {
  return typeof process === 'object' && process.env.TACTIQL_PRINT_REPEATS === '1';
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

  // A set that prints `__typename` (every set below the root) leaves out of its inline fragments the fields they only repeat.
  const typenamed = options.typename || fields.has('__typename');
  for (const [type, inline] of byKey(withKeyFragments(set, options))) {
    if (isEmpty(inline)) continue;
    // An inline fragment inherits the key fields its enclosing set selects; at an
    // operation's root there are none to add. `__typename` too, as urql adds it to every
    // selection set below the root: its formatting then leaves the document as it is.
    const inner: SetOptions = { typename: true, include: options.include, inline: true, keys: options.keys && keys, print: options.print };
    const own = typenamed && !printRepeats() ? withoutRepeats(inline, fields) : inline;
    // A fragment left with nothing to select but `__typename` is not printed; one whose type's key fields the set lacks still is.
    if (isEmpty(own) && !withKeys(own, inner).fields.size) continue;
    lines.push(`${indent}... on ${type} {\n${printSelections(own, indent + '  ', inner)}\n${indent}}`);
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
  const declared = [
    ...operation.variables.map((v) => `$${v.name}: ${v.type}${v.default === undefined ? '' : ` = ${v.default}`}`),
    ...(options.directives?.variables ?? []).map((v) => `$${v.name}: ${v.type}`),
  ];
  const variables = declared.length ? `(${declared.join(', ')})` : '';
  const directives = options.directives ? printDirectives(options.directives.variables, options.directives.list, operation.operation) : '';
  const body = printSelections(operation.set, '  ', { typename: false, include: undefined, keys: undefined, print: options });
  return `${operation.operation} ${operation.name}${variables}${directives} {\n${body}\n}`;
}

export function printFragment(fragment: FragmentIR, options: PrintOptions = {}): string {
  const body = printSelections(fragment.set, '  ', { typename: true, include: undefined, keys: [], print: options });
  // Fragment variable definitions (the fragment arguments RFC), only in native output.
  const variables = fragment.arguments.length
    ? `(${fragment.arguments.map((arg) => `$${arg.name}: ${arg.type}${arg.default ? ` = ${printValue(arg.default)}` : ''}`).join(', ')})`
    : '';
  return `fragment ${fragment.name}${variables} on ${fragment.on} {\n${body}\n}`;
}
