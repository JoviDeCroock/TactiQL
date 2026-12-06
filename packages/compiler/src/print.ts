import type { ArgValue, Argument, FragmentIR, OperationIR, SelectionSet } from './ir.ts';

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

/**
 * Prints selections in a canonical order (fields, inline fragments, then spreads, each
 * sorted) so that the same set of reads always produces the same document and hash,
 * no matter in which order the code reads them.
 */
function printSelections(
  set: SelectionSet,
  indent: string,
  options: { typename: boolean; include: string | undefined },
): string {
  const lines: string[] = [];
  if (options.typename && !set.fields.has('__typename')) lines.push(`${indent}__typename`);

  for (const [key, field] of byKey(set.fields)) {
    let line = indent;
    if (key !== field.name) line += `${key}: `;
    line += field.name + printArguments(field.args);
    // A parent that is already guarded by the same variable makes this directive redundant.
    const guarded = field.include !== undefined && field.include !== options.include;
    if (guarded) line += ` @include(if: $${field.include})`;
    if (field.set) {
      const inner = printSelections(field.set, indent + '  ', {
        typename: true,
        include: field.include ?? options.include,
      });
      line += ` {\n${inner}\n${indent}}`;
    }
    lines.push(line);
  }

  for (const [type, inline] of byKey(set.inline)) {
    if (isEmpty(inline)) continue;
    const inner = printSelections(inline, indent + '  ', { typename: false, include: options.include });
    lines.push(`${indent}... on ${type} {\n${inner}\n${indent}}`);
  }

  for (const [, spread] of byKey(set.spreads)) {
    const guarded = spread.include !== undefined && spread.include !== options.include;
    const args = spread.bindings ? printArguments(spread.bindings) : '';
    lines.push(`${indent}...${spread.name}${args}${guarded ? ` @include(if: $${spread.include})` : ''}`);
  }

  // GraphQL does not allow empty selection sets; `__typename` is always selectable.
  if (!lines.length) lines.push(`${indent}__typename`);
  return lines.join('\n');
}

export function printOperation(operation: OperationIR): string {
  const variables = operation.variables.length
    ? `(${operation.variables.map((v) => `$${v.name}: ${v.type}${v.default === undefined ? '' : ` = ${v.default}`}`).join(', ')})`
    : '';
  const body = printSelections(operation.set, '  ', { typename: false, include: undefined });
  return `${operation.operation} ${operation.name}${variables} {\n${body}\n}`;
}

export function printFragment(fragment: FragmentIR): string {
  const body = printSelections(fragment.set, '  ', { typename: true, include: undefined });
  // Fragment variable definitions (the fragment arguments RFC), only in native output.
  const variables = fragment.arguments.length
    ? `(${fragment.arguments.map((arg) => `$${arg.name}: ${arg.type}${arg.default ? ` = ${printValue(arg.default)}` : ''}`).join(', ')})`
    : '';
  return `fragment ${fragment.name}${variables} on ${fragment.on} {\n${body}\n}`;
}
