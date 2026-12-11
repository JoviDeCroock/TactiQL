/**
 * `<Later>`: one response delivered in parts (`@defer`). A fragment spread at a JSX site inside
 * `<Later>` is `...F @defer(label: "<Function>_<Component>")` (see `LaterSite` in analyze.ts); what
 * the compiled code hands the runtime is here: an operation's parts (its artifact's `parts`) and,
 * for each `<Later>` element, the objects its parts arrive on (the `$parts` prop).
 */
import { getNamedType, isListType, isNonNullType, isObjectType, isInterfaceType, Kind, parse, visit, type DirectiveNode, type FragmentDefinitionNode, type GraphQLOutputType, type GraphQLSchema, type SelectionSetNode } from 'graphql';
import type { FragmentIR, SelectionSet } from './ir.ts';

/** A part of an operation's response: its label, the fragment, and the path to the objects it arrives on (`*`: every item of a list). */
export interface OperationPart {
  readonly label: string;
  readonly fragment: string;
  readonly path: readonly string[];
}

/** The parts of a document, in document order (a fragment's at each place it is spread). */
export function operationParts(schema: GraphQLSchema, document: string): OperationPart[] {
  if (!document.includes('@defer')) return [];
  const parsed = parse(document, { noLocation: true });
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of parsed.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
  const out: OperationPart[] = [];
  const walk = (set: SelectionSetNode, type: string, path: readonly string[], seen: ReadonlySet<string>): void => {
    const parent = schema.getType(type);
    for (const selection of set.selections) {
      if (selection.kind === Kind.FIELD) {
        if (!selection.selectionSet || !(isObjectType(parent) || isInterfaceType(parent))) continue;
        const field = parent.getFields()[selection.name.value];
        if (!field) continue;
        const key = selection.alias?.value ?? selection.name.value;
        walk(selection.selectionSet, getNamedType(field.type).name, [...path, key, ...listSteps(field.type)], seen);
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        walk(selection.selectionSet, selection.typeCondition?.name.value ?? type, path, seen);
      } else {
        const name = selection.name.value;
        const fragment = fragments.get(name);
        if (!fragment || seen.has(name)) continue;
        const defer = selection.directives?.find((directive) => directive.name.value === 'defer');
        const label = defer?.arguments?.find((argument) => argument.name.value === 'label')?.value;
        if (label?.kind === Kind.STRING) out.push({ label: label.value, fragment: name, path });
        walk(fragment.selectionSet, fragment.typeCondition.name.value, path, new Set([...seen, name]));
      }
    }
  };
  for (const definition of parsed.definitions) {
    if (definition.kind !== Kind.OPERATION_DEFINITION) continue;
    const root = definition.operation === 'query' ? schema.getQueryType() : definition.operation === 'mutation' ? schema.getMutationType() : schema.getSubscriptionType();
    if (root) walk(definition.selectionSet, root.name, [], new Set());
  }
  return out;
}

/**
 * The labels two `@defer` directives of a document carry: two parts the response cannot tell apart.
 * One directive reached by two paths (a fragment with a `<Later>` spread under two objects) is one
 * part arriving at each, as in the rows of a list.
 */
export function labelsTwice(document: string): Set<string> {
  const seen = new Set<string>();
  const twice = new Set<string>();
  visit(parse(document, { noLocation: true }), {
    Directive(directive) {
      if (directive.name.value !== 'defer') return;
      const label = directive.arguments?.find((argument) => argument.name.value === 'label')?.value;
      if (label?.kind !== Kind.STRING) return;
      if (seen.has(label.value)) twice.add(label.value);
      seen.add(label.value);
    },
  });
  return twice;
}

/**
 * The `@include` and `@skip` conditions of a selection, as literals: `$open`, `!$open`, and `false`
 * for one never there (`@include(if: false)`).
 */
export function conditionsOf(directives: readonly DirectiveNode[] | undefined): string[] {
  const out: string[] = [];
  for (const directive of directives ?? []) {
    const include = directive.name.value === 'include';
    if (!include && directive.name.value !== 'skip') continue;
    const value = directive.arguments?.find((argument) => argument.name.value === 'if')?.value;
    if (value?.kind === Kind.VARIABLE) out.push(`${include ? '' : '!'}$${value.name.value}`);
    else if (value?.kind === Kind.BOOLEAN && value.value !== include) out.push('false');
  }
  return out;
}

/**
 * Whether a selection under the conditions `outer` is there whenever one under `inner` is: each of
 * its conditions is one of `inner`'s (none: always there). `$not_open` is not implied by `$open`.
 */
export function implied(outer: readonly string[], inner: readonly string[]): boolean {
  return outer.every((condition) => inner.includes(condition));
}

/** A field of a document at a response path, the conditions it is selected under, and the part it is in. */
interface Selected {
  readonly path: string;
  readonly conditions: readonly string[];
  readonly part: string | undefined;
  /** The field's name, and the type it is selected on (with a schema). */
  readonly name: string;
  readonly on: string | undefined;
  /** The fragment it is written in (the innermost); undefined in the operation itself. */
  readonly fragment: string | undefined;
}

/** Every field selection of a document, through its fragments, with its conditions and part. */
function selections(document: string, schema?: GraphQLSchema): Selected[] {
  const parsed = parse(document, { noLocation: true });
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of parsed.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
  const out: Selected[] = [];
  const fieldType = (on: string | undefined, name: string): string | undefined => {
    const parent = on === undefined ? undefined : schema?.getType(on);
    return parent && (isObjectType(parent) || isInterfaceType(parent)) ? parent.getFields()[name] && getNamedType(parent.getFields()[name]!.type).name : undefined;
  };
  const walk = (set: SelectionSetNode, on: string | undefined, path: readonly string[], conditions: readonly string[], part: string | undefined, fragment: string | undefined, seen: ReadonlySet<string>): void => {
    for (const selection of set.selections) {
      const here = [...conditions, ...conditionsOf(selection.directives)];
      if (selection.kind === Kind.FIELD) {
        const at = [...path, selection.alias?.value ?? selection.name.value];
        out.push({ path: at.join('.'), conditions: here, part, name: selection.name.value, on, fragment });
        if (selection.selectionSet) walk(selection.selectionSet, fieldType(on, selection.name.value), at, here, part, fragment, seen);
        continue;
      }
      const label = selection.directives?.find((directive) => directive.name.value === 'defer')?.arguments?.find((argument) => argument.name.value === 'label')?.value;
      const inner = label?.kind === Kind.STRING ? label.value : part;
      if (selection.kind === Kind.INLINE_FRAGMENT) walk(selection.selectionSet, selection.typeCondition?.name.value ?? on, path, here, inner, fragment, seen);
      else if (!seen.has(selection.name.value)) {
        const definition = fragments.get(selection.name.value);
        if (definition) walk(definition.selectionSet, definition.typeCondition.name.value, path, here, inner, selection.name.value, new Set([...seen, selection.name.value]));
      }
    }
  };
  for (const definition of parsed.definitions) {
    if (definition.kind !== Kind.OPERATION_DEFINITION) continue;
    const root = definition.operation === 'query' ? schema?.getQueryType() : definition.operation === 'mutation' ? schema?.getMutationType() : schema?.getSubscriptionType();
    walk(definition.selectionSet, root?.name, [], [], undefined, undefined, new Set());
  }
  return out;
}

/** Whether a selection in a part is there at once: the first part selects the field whenever the part does. */
const atOnce = (outside: readonly Selected[], selection: Selected): boolean =>
  outside.some((other) => other.path === selection.path && implied(other.conditions, selection.conditions));

/**
 * Whether a field at a response path that a part selects (`label`; any part without it) comes with
 * the first part: it is selected there outside every deferred spread whenever the part selects it
 * (key fields are, and what is read outside `<Later>` too, under no condition the part's does not have).
 */
export function firstPartHas(document: string, path: readonly string[], label?: string): boolean {
  if (!document.includes('@defer')) return true;
  const all = selections(document);
  const key = path.join('.');
  const outside = all.filter((selection) => selection.part === undefined);
  const inside = all.filter((selection) => selection.path === key && selection.part !== undefined && (label === undefined || selection.part === label));
  return inside.length ? inside.every((selection) => atOnce(outside, selection)) : outside.some((selection) => selection.path === key);
}

/**
 * The labels of parts that bring nothing the first part does not: every field of the deferred
 * fragment (deeply) is also selected outside it on the same object whenever the part is, so it is
 * there at once. (`open ? <Later><Title /></Later> : <Title />` selects it under `$not_open` outside
 * and `$open` inside: the part is not empty.)
 */
export function emptyParts(document: string): string[] {
  return emptyPartsOf(document).map((part) => part.label);
}

/** A part that brings nothing the first part does not (see `emptyParts`), with what it selects and who selects it outside. */
export interface EmptyPart {
  readonly label: string;
  /** Its fields but `__typename`: the response path, the field's name, whether it is a key field of its type, and the fragment that selects it outside (undefined: the operation itself). */
  readonly fields: readonly { readonly path: string; readonly name: string; readonly key: boolean; readonly by: string | undefined; readonly asked?: string }[];
}

/**
 * `emptyParts`, with each part's fields: what a message says of it (QA12 #6, #7). `keysOf` gives a type's key fields.
 * `askedBy` names the `startQuery(object)` that asks by a field a fragment reads (its key): the child needs it to start
 * its request, so it belongs to the first part under any `keyFields` setting, as a key field does (QA13 #14).
 */
export function emptyPartsOf(
  document: string,
  schema?: GraphQLSchema,
  keysOf?: (type: string) => readonly string[],
  askedBy?: (fragment: string, field: string) => string | undefined,
): EmptyPart[] {
  if (!document.includes('@defer')) return [];
  const all = selections(document, schema);
  const outside = all.filter((selection) => selection.part === undefined);
  const parts = new Map<string, Selected[]>();
  for (const selection of all) if (selection.part !== undefined) parts.set(selection.part, [...(parts.get(selection.part) ?? []), selection]);
  const out: EmptyPart[] = [];
  for (const [label, inside] of parts) {
    const asked = (selection: Selected) => (selection.fragment !== undefined ? askedBy?.(selection.fragment, selection.name) : undefined);
    if (!inside.every((selection) => atOnce(outside, selection) || asked(selection) !== undefined)) continue;
    const fields: EmptyPart['fields'][number][] = [];
    for (const selection of inside) {
      if (selection.name === '__typename' || fields.some((field) => field.path === selection.path)) continue;
      const key = selection.on !== undefined && !!keysOf?.(selection.on).includes(selection.name);
      const by = outside.find((other) => other.path === selection.path && implied(other.conditions, selection.conditions) && other.fragment !== undefined)?.fragment;
      const askedBy_ = by === undefined ? asked(selection) : undefined;
      fields.push({ path: selection.path, name: selection.name, key, by, ...(askedBy_ !== undefined ? { asked: askedBy_ } : {}) });
    }
    out.push({ label, fields });
  }
  return out;
}

/** `*` for each list a field's type is (`[[Todo]]`: two). */
function listSteps(type: GraphQLOutputType): string[] {
  const steps: string[] = [];
  for (let at: GraphQLOutputType = type; ; ) {
    if (isNonNullType(at)) at = at.ofType;
    else if (isListType(at)) {
      steps.push('*');
      at = at.ofType;
    } else return steps;
  }
}

/**
 * What tells that everything a part brings is there, on the object it is spread on: a path of
 * response keys to each leaf it selects (`"*"` for every item of a list), from the fragment and
 * the fragments it spreads, always, on the same type, at any depth. Left out: the object's own key
 * fields (in the first part) and `__typename`. Every path there (a missing key on the way: not;
 * `null` or an empty list on the way: nothing below to wait for) means every field the part selects
 * is in, whichever part brought it: the first part may select some of them too (`author { name }`
 * outside, `author { avatar }` in the part), so the top-level keys alone cannot tell.
 *
 * None (`[]`: in once the response is complete) when a field of the part has no path that tells:
 * one under `@include` (`{open && todo.done}`: there or not, by a variable `<Later>` does not see),
 * one whose key an argument value of the fragment changes, one in an inline fragment or in a spread
 * on another type (by the object's type), or in a spread under `@include`.
 */
export function partKeys(
  fragment: FragmentIR,
  fragmentOf: (name: string, file: string) => FragmentIR | undefined,
  keyFields: (type: string) => readonly string[],
  typeOf: (type: string, field: string) => GraphQLOutputType | undefined,
): string[][] {
  const out = new Map<string, string[]>();
  let untold = false;
  const visit = (set: SelectionSet, prefix: readonly string[], seen: ReadonlySet<string>): boolean => {
    let found = false;
    const keys = prefix.length ? [] : keyFields(set.type);
    if (set.inline.size) untold = true;
    for (const field of set.fields.values()) {
      if (field.name === '__typename' || keys.includes(field.name)) continue;
      // (A key field is selected whatever guards its reads: see `withKeys` in print.ts.)
      const guarded = field.cond !== null && !keyFields(set.type).includes(field.name);
      if (guarded || field.args.some((argument) => JSON.stringify(argument.value).includes('"variable"'))) {
        untold = true;
        continue;
      }
      const type = typeOf(set.type, field.name);
      // An object: its leaves, through its lists; one with none of its own (only keys under @include): the object.
      if (field.set && visit(field.set, [...prefix, field.key, ...(type ? listSteps(type) : [])], seen)) {
        found = true;
        continue;
      }
      const path = [...prefix, field.key];
      out.set(JSON.stringify(path), path);
      found = true;
    }
    for (const spread of set.spreads.values()) {
      // (A part of its own has a `<Later>` of its own.)
      if (spread.defer !== undefined || seen.has(spread.name)) continue;
      const child = fragmentOf(spread.name, spread.file);
      if (spread.cond !== null || !child || child.on !== set.type) untold = true;
      else if (visit(child.set, prefix, new Set([...seen, spread.name]))) found = true;
    }
    return found;
  };
  visit(fragment.set, [], new Set([fragment.name]));
  if (untold) return [];
  return [...out.values()].sort((a, b) => (a.join('.') < b.join('.') ? -1 : a.join('.') > b.join('.') ? 1 : 0));
}
