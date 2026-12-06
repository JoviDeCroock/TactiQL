/**
 * What the artifact of a development build carries for the runtime's checks (the
 * `verify` option of the transform): how the operation binds each fragment's
 * arguments, so a read inside a fragment component can be compared with the value the
 * operation was started with, the defaults of its variables, and which response keys
 * are selected only under a condition, so the guard can say why such a field is missing.
 */
import {
  Kind,
  parse,
  parseValue,
  valueFromASTUntyped,
  type DirectiveNode,
  type FragmentDefinitionNode,
  type SelectionSetNode,
} from 'graphql';
import type { ArgValue } from './ir.ts';

export interface VerifyInfo {
  fragments?: Record<string, Record<string, { variable: string } | { value: unknown }>>;
  defaults?: Record<string, unknown>;
  conditions?: Record<string, string[]>;
}

/** A fragment argument's value as the runtime compares it; undefined when it holds variables inside. */
function bound(value: ArgValue | undefined): { variable: string } | { value: unknown } | undefined {
  if (!value) return { value: undefined };
  if (value.kind === 'variable') return { variable: value.name };
  const plain = (inner: ArgValue): { value: unknown } | undefined => {
    if (inner.kind === 'variable') return undefined;
    if (inner.kind === 'constant') return { value: valueFromASTUntyped(parseValue(inner.text)) };
    if (inner.kind === 'list') {
      const items = inner.items.map(plain);
      return items.every((item) => item) ? { value: items.map((item) => item!.value) } : undefined;
    }
    const fields = inner.fields.map((field) => [field.name, plain(field.value)] as const);
    return fields.every(([, item]) => item) ? { value: Object.fromEntries(fields.map(([name, item]) => [name, item!.value])) } : undefined;
  };
  return plain(value);
}

/** Variables of the `@include`/`@skip` directives in a list. */
function conditionVariables(directives: readonly DirectiveNode[] | undefined): string[] {
  const out: string[] = [];
  for (const directive of directives ?? []) {
    if (directive.name.value !== 'include' && directive.name.value !== 'skip') continue;
    for (const arg of directive.arguments ?? []) if (arg.value.kind === Kind.VARIABLE) out.push(arg.value.name.value);
  }
  return out;
}

export function verifyInfo(document: string, bindings: ReadonlyMap<string, ReadonlyMap<string, ArgValue | undefined>>): VerifyInfo | undefined {
  const info: VerifyInfo = {};

  const fragments: NonNullable<VerifyInfo['fragments']> = {};
  for (const [fragment, env] of bindings) {
    const args: Record<string, { variable: string } | { value: unknown }> = {};
    for (const [name, value] of env) {
      const known = bound(value);
      if (known) args[name] = known;
    }
    if (Object.keys(args).length) fragments[fragment] = args;
  }
  if (Object.keys(fragments).length) info.fragments = fragments;

  // A field is selected under a condition when it, or an inline fragment or fragment
  // spread between it and its parent field, has one.
  const ast = parse(document, { noLocation: true });
  // A variable left out takes the default of its definition (`$n: Int = 2`, from a fragment argument's default).
  const defaults: Record<string, unknown> = {};
  for (const definition of ast.definitions) {
    if (definition.kind !== Kind.OPERATION_DEFINITION) continue;
    for (const variable of definition.variableDefinitions ?? []) {
      if (variable.defaultValue) defaults[variable.variable.name.value] = valueFromASTUntyped(variable.defaultValue);
    }
  }
  if (Object.keys(defaults).length) info.defaults = defaults;
  const definitions = new Map<string, FragmentDefinitionNode>();
  for (const definition of ast.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) definitions.set(definition.name.value, definition);
  const conditions = new Map<string, Set<string>>();
  const visit = (set: SelectionSetNode | undefined, around: readonly string[], seen: ReadonlySet<string>): void => {
    for (const selection of set?.selections ?? []) {
      const own = [...around, ...conditionVariables(selection.directives)];
      if (selection.kind === Kind.FIELD) {
        if (own.length) {
          const key = selection.alias?.value ?? selection.name.value;
          let known = conditions.get(key);
          if (!known) conditions.set(key, (known = new Set()));
          for (const name of own) known.add(name);
        }
        visit(selection.selectionSet, [], seen);
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        visit(selection.selectionSet, own, seen);
      } else {
        const name = selection.name.value;
        if (seen.has(name)) continue;
        visit(definitions.get(name)?.selectionSet, own, new Set([...seen, name]));
      }
    }
  };
  for (const definition of ast.definitions) if (definition.kind === Kind.OPERATION_DEFINITION) visit(definition.selectionSet, [], new Set());
  if (conditions.size) info.conditions = Object.fromEntries([...conditions].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, names]) => [key, [...names].sort()]));

  return info.fragments || info.defaults || info.conditions ? info : undefined;
}
