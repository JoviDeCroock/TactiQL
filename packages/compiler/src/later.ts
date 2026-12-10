/**
 * `<Later>`: one response delivered in parts (`@defer`). A fragment spread at a JSX site inside
 * `<Later>` is `...F @defer(label: "<Function>_<Component>")` (see `LaterSite` in analyze.ts); what
 * the compiled code hands the runtime is here: an operation's parts (its artifact's `parts`) and,
 * for each `<Later>` element, the objects its parts arrive on (the `$parts` prop).
 */
import { getNamedType, isListType, isNonNullType, isObjectType, isInterfaceType, Kind, parse, type FragmentDefinitionNode, type GraphQLOutputType, type GraphQLSchema, type SelectionSetNode } from 'graphql';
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
 * Whether a field at a response path comes with the first part: it is selected there outside
 * every deferred spread (key fields are, and what is read outside `<Later>` too).
 */
export function firstPartHas(document: string, path: readonly string[]): boolean {
  if (!document.includes('@defer')) return true;
  const parsed = parse(document, { noLocation: true });
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of parsed.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
  // The selection sets at a key of a set, at once: through inline fragments and spreads without @defer.
  const at = (set: SelectionSetNode, key: string, out: (SelectionSetNode | null)[], seen: ReadonlySet<string>): void => {
    for (const selection of set.selections) {
      if (selection.kind === Kind.FIELD) {
        if ((selection.alias?.value ?? selection.name.value) === key) out.push(selection.selectionSet ?? null);
      } else if (selection.directives?.some((directive) => directive.name.value === 'defer')) {
        continue;
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        at(selection.selectionSet, key, out, seen);
      } else if (!seen.has(selection.name.value)) {
        const fragment = fragments.get(selection.name.value);
        if (fragment) at(fragment.selectionSet, key, out, new Set([...seen, selection.name.value]));
      }
    }
  };
  let sets: (SelectionSetNode | null)[] = parsed.definitions.flatMap((definition) => (definition.kind === Kind.OPERATION_DEFINITION ? [definition.selectionSet] : []));
  for (const key of path) {
    const next: (SelectionSetNode | null)[] = [];
    for (const set of sets) if (set) at(set, key, next, new Set());
    if (!next.length) return false;
    sets = next;
  }
  return true;
}

/**
 * The labels of parts that bring nothing the first part does not: every field of the deferred
 * fragment (deeply) is also selected outside it on the same object, so it is there at once.
 */
export function emptyParts(document: string): string[] {
  if (!document.includes('@defer')) return [];
  const parsed = parse(document, { noLocation: true });
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of parsed.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
  type Shape = Map<string, Shape>;
  const deferred = (selection: { directives?: readonly { name: { value: string } }[] | undefined }) =>
    !!selection.directives?.some((directive) => directive.name.value === 'defer');
  // What a set selects at once (not through a deferred spread), by response key, deeply.
  const shape = (set: SelectionSetNode, out: Shape = new Map(), seen: ReadonlySet<string> = new Set()): Shape => {
    for (const selection of set.selections) {
      if (selection.kind === Kind.FIELD) {
        const key = selection.alias?.value ?? selection.name.value;
        const inner = out.get(key) ?? new Map();
        if (selection.selectionSet) shape(selection.selectionSet, inner, seen);
        out.set(key, inner);
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        if (!deferred(selection)) shape(selection.selectionSet, out, seen);
      } else if (!deferred(selection) && !seen.has(selection.name.value)) {
        const fragment = fragments.get(selection.name.value);
        if (fragment) shape(fragment.selectionSet, out, new Set([...seen, selection.name.value]));
      }
    }
    return out;
  };
  const covers = (outside: Shape, part: Shape): boolean =>
    [...part].every(([key, inner]) => outside.has(key) && covers(outside.get(key)!, inner));
  const out: string[] = [];
  const walk = (set: SelectionSetNode, seen: ReadonlySet<string>): void => {
    const outside = shape(set);
    for (const selection of set.selections) {
      if (selection.kind === Kind.FIELD) {
        if (selection.selectionSet) walk(selection.selectionSet, seen);
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        walk(selection.selectionSet, seen);
      } else {
        const fragment = fragments.get(selection.name.value);
        if (!fragment || seen.has(selection.name.value)) continue;
        const label = selection.directives?.find((directive) => directive.name.value === 'defer')?.arguments?.find((argument) => argument.name.value === 'label')?.value;
        if (label?.kind === Kind.STRING && covers(outside, shape(fragment.selectionSet))) out.push(label.value);
        walk(fragment.selectionSet, new Set([...seen, selection.name.value]));
      }
    }
  };
  for (const definition of parsed.definitions) if (definition.kind === Kind.OPERATION_DEFINITION) walk(definition.selectionSet, new Set());
  return [...new Set(out)];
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
 * The response keys a part brings on the object it is spread on, that tell it arrived: the
 * fragment's fields (and those of fragments it spreads there, always) that are not key fields,
 * have no `@include` of their own, and whose key no argument value of the fragment changes.
 * Some may also come with the first part (selected outside it); all of them there means the part is.
 */
export function partKeys(fragment: FragmentIR, fragmentOf: (name: string, file: string) => FragmentIR | undefined, keyFields: (type: string) => readonly string[]): string[] {
  const out = new Set<string>();
  const visit = (set: SelectionSet, seen: ReadonlySet<string>): void => {
    const keys = keyFields(set.type);
    for (const field of set.fields.values()) {
      if (field.cond !== null || field.name === '__typename' || keys.includes(field.name)) continue;
      if (field.args.some((argument) => JSON.stringify(argument.value).includes('"variable"'))) continue;
      out.add(field.key);
    }
    for (const spread of set.spreads.values()) {
      if (spread.cond !== null || spread.defer !== undefined || seen.has(spread.name)) continue;
      const child = fragmentOf(spread.name, spread.file);
      if (child && child.on === set.type) visit(child.set, new Set([...seen, spread.name]));
    }
  };
  visit(fragment.set, new Set([fragment.name]));
  return [...out].sort();
}
