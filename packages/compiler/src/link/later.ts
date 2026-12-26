/**
 * `<Later>`: one response delivered in parts (`@defer`). A fragment spread at a JSX site inside
 * `<Later>` is `...F @defer(label: "<Function>_<Component>")` (see `LaterSite` in analysis-results.ts); what
 * the compiled code hands the runtime is here: an operation's parts (its artifact's `parts`) and,
 * for each `<Later>` element, the objects its parts arrive on (the `$parts` prop).
 */
import {
  getNamedType,
  isAbstractType,
  isListType,
  isNonNullType,
  isObjectType,
  isInterfaceType,
  Kind,
  parse,
  print,
  visit,
  type DirectiveNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLOutputType,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionNode,
  type SelectionSetNode,
  type VariableDefinitionNode,
} from 'graphql';
import { createHash } from 'node:crypto';
import { askedAgain } from './again.ts';
import { asSent } from './link-functions.ts';
import { ownNames } from './own-names.ts';
import type { FragmentIR, SelectionSet } from '../ir.ts';
import type { SchemaModel } from '../schema/schema.ts';

/** A part of an operation's response: its label, the fragment, and the path to the objects it arrives on (`*`: every item of a list). */
export interface OperationPart {
  readonly label: string;
  readonly fragment: string;
  readonly path: readonly string[];
}

/** How a `<Later>`'s retry asks a part of a query (see `partRetry`): alone (`retry`), or the whole query (`whole`, why). */
export interface PartRetryWay {
  readonly label: string;
  readonly retry?: PartRetry | undefined;
  readonly whole?: string | undefined;
}

/**
 * The operation a `<Later>`'s retry sends for a part that failed: the part's fragment on its object,
 * asked by the object's key as `startQuery(object)` asks it (`node(id:)`, or the Query field the
 * config's `refetch` names), or on the query root. The runtime gives its answer to the query's
 * result at the part's place, so the part shows without the query being asked again.
 */
export interface PartRetry {
  /** `<label>_retry`. */
  readonly name: string;
  /** The document as the compiler prints it. */
  readonly document: string;
  /** The document as urql sends it (see `asSent`), which the persisted manifest stores. */
  readonly sent: string;
  /** SHA-256 of `sent`: the persisted operation id. */
  readonly id: string;
  /** The keys `sent` gives fields one key cannot hold (see own-names.ts), by the key the code reads each by. */
  readonly names?: Readonly<Record<string, string>> | undefined;
  /** How it is asked: `node`, the Query field, or `root` for a part on the query root. */
  readonly by: string;
  /** Its variables read off the object: variable name → the object's key field. */
  readonly keys: Readonly<Record<string, string>>;
  /** The arguments of the field it is asked by (`id` of `node(id:)`), for what `tactiql print` says. */
  readonly arguments: readonly string[];
  /**
   * The variables of the query it declares: its fragment's (and those of the fragments it spreads).
   * Not those of the config's operation directives, which it declares and writes as the query does.
   */
  readonly variables: readonly string[];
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
 * What a `<Later>`'s retry of a part asks, in the words of `tactiql print` and the operations snapshot:
 * `<Later> page_TodoPage_Comments: a retry asks the part alone, by todo(id:): page_TodoPage_Comments_retry · id b81d08527497`,
 * or `<Later> list_Row_Comments: a retry asks the whole query: the part is in each item of todos`.
 */
export function retryLine(way: PartRetryWay): string {
  if (!way.retry) return `<Later> ${way.label}: a retry asks the whole query: ${way.whole ?? 'the part cannot be asked alone'}`;
  const { retry } = way;
  const how = retry.by === 'root' ? 'on the query root' : `by ${retry.by}(${retry.arguments.map((name) => `${name}:`).join(' ')})`;
  return `<Later> ${way.label}: a retry asks the part alone, ${how}: ${retry.name} · id ${retry.id.slice(0, 12)}`;
}

/**
 * How a `<Later>`'s retry asks a part of a query that failed: alone (`{ retry }`), or by asking the
 * query again (`{ whole }`, with why): a part in each item of a list (one request per item, where a
 * failure is usually every item's), on an object whose type cannot be asked by its key, or one whose
 * key the first part does not bring. `keysOf` gives a type's key fields; `configured` the config's
 * `refetch` field of a type.
 */
export function partRetry(
  model: SchemaModel,
  document: string,
  part: Pick<OperationPart, 'label' | 'fragment' | 'path'>,
  keysOf: (type: string) => readonly string[],
  configured: (type: string) => string | undefined,
): { retry: PartRetry } | { whole: string } {
  const list = part.path.indexOf('*');
  if (list >= 0) {
    const at = part.path.slice(0, list).join('.');
    return { whole: `the part is in each item of ${at || 'the list'}` };
  }
  const schema = model.schema;
  const parsed = parse(document, { noLocation: true });
  const operation = parsed.definitions.find((definition): definition is OperationDefinitionNode => definition.kind === Kind.OPERATION_DEFINITION);
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of parsed.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
  const fragment = fragments.get(part.fragment);
  if (!operation || !fragment) return { whole: `the part's fragment ${part.fragment} is not in the document` };
  // The fragment and those it spreads, each once, without `@defer`: a retry answers the part whole, in one more payload.
  const used: FragmentDefinitionNode[] = [];
  const variables = new Set<string>();
  const strip = (node: FragmentDefinitionNode): FragmentDefinitionNode =>
    visit(node, {
      FragmentSpread(spread) {
        const directives = spread.directives?.filter((directive) => directive.name.value !== 'defer');
        return directives?.length === spread.directives?.length ? undefined : { ...spread, directives };
      },
    });
  const collect = (name: string) => {
    if (used.some((each) => each.name.value === name)) return;
    const found = fragments.get(name);
    if (!found) return;
    used.push(strip(found));
    visit(found, {
      Variable(variable) {
        variables.add(variable.name.value);
      },
      FragmentSpread(spread) {
        collect(spread.name.value);
      },
    });
  };
  collect(part.fragment);
  const declared = (operation.variableDefinitions ?? []).filter((definition) => variables.has(definition.variable.name.value));
  // The query's own directives (the config's operation directives), with the variables they take.
  const directives = operation.directives ?? [];
  const directiveVariables = new Set<string>();
  for (const directive of directives) visit(directive, { Variable: (variable) => void directiveVariables.add(variable.name.value) });
  const directiveDeclared = (operation.variableDefinitions ?? [])
    .filter((definition) => directiveVariables.has(definition.variable.name.value) && !variables.has(definition.variable.name.value));
  const type = fragment.typeCondition.name.value;
  const name = `${part.label}_retry`;
  // The part's spread keeps its `@defer`: a part that fails again stays the part's failure, as in
  // the query (without it, a field of the part that is not nullable would null its object).
  const defer: DirectiveNode = {
    kind: Kind.DIRECTIVE,
    name: { kind: Kind.NAME, value: 'defer' },
    arguments: [{ kind: Kind.ARGUMENT, name: { kind: Kind.NAME, value: 'label' }, value: { kind: Kind.STRING, value: part.label } }],
  };
  const spread: SelectionNode = { kind: Kind.FRAGMENT_SPREAD, name: { kind: Kind.NAME, value: part.fragment }, directives: [defer] };
  const field = (value: string): FieldNode => ({ kind: Kind.FIELD, name: { kind: Kind.NAME, value } });
  const set = (selections: readonly SelectionNode[]): SelectionSetNode => ({ kind: Kind.SELECTION_SET, selections });
  const variable = (value: string) => ({ kind: Kind.VARIABLE, name: { kind: Kind.NAME, value } }) as const;
  const definitionOf = (value: string, typeText: string): VariableDefinitionNode => ({
    kind: Kind.VARIABLE_DEFINITION,
    variable: variable(value),
    type: parse(`query($v: ${typeText}) { __typename }`, { noLocation: true }).definitions.flatMap((each) => (each.kind === Kind.OPERATION_DEFINITION ? [each.variableDefinitions![0]!.type] : []))[0]!,
  });
  const taken = new Set((operation.variableDefinitions ?? []).map((definition) => definition.variable.name.value));
  const fresh = (base: string) => {
    let candidate = base;
    for (let index = 2; taken.has(candidate); index++) candidate = `${base}${index}`;
    taken.add(candidate);
    return candidate;
  };
  const build = (selections: readonly SelectionNode[], extra: readonly VariableDefinitionNode[]) => {
    const definition: OperationDefinitionNode = {
      kind: Kind.OPERATION_DEFINITION,
      operation: 'query' as OperationDefinitionNode['operation'],
      name: { kind: Kind.NAME, value: name },
      variableDefinitions: [...extra, ...declared, ...directiveDeclared],
      ...(directives.length ? { directives } : {}),
      selectionSet: set(selections),
    };
    return print({ kind: Kind.DOCUMENT, definitions: [definition, ...used.sort((a, b) => (a.name.value < b.name.value ? -1 : a.name.value > b.name.value ? 1 : 0))] });
  };
  const variablesOf = () => declared.map((definition) => definition.variable.name.value);
  const texts = (document: string) => {
    const named = ownNames(schema, parse(document), document);
    const sent = asSent(named?.document ?? document);
    return { document, sent, ...(named ? { names: named.names } : {}), id: createHash('sha256').update(sent).digest('hex') };
  };
  // A part on the query root: its fragment, with the query's variables it reads.
  if (!part.path.length) return { retry: { name, ...texts(build([spread], [])), by: 'root', keys: {}, arguments: [], variables: variablesOf() } };
  // The object's key fields, of each type it may be: they come with the first part, and with the retry.
  const members = isAbstractType(schema.getType(type)) ? model.possibleTypes(type) : [type];
  const keyed = members.map((member) => ({ member, keys: keysOf(member) }));
  const lacking = keyed.find((each) => !each.keys.length);
  if (lacking) return { whole: `${lacking.member} has no key fields` };
  const keySelections: SelectionNode[] = [
    field('__typename'),
    ...keyed.map(({ member, keys }): SelectionNode => ({
      kind: Kind.INLINE_FRAGMENT,
      typeCondition: { kind: Kind.NAMED_TYPE, name: { kind: Kind.NAME, value: member } },
      selectionSet: set(keys.map(field)),
    })),
    spread,
  ];
  const ways = members.map((member) => askedAgain(model, member, configured(member)));
  // `node(id:)` when each type the object may be is asked so.
  if (ways.every((way) => 'by' in way && way.by === 'node')) {
    if (keyed.some((each) => !each.keys.includes('id'))) return { whole: `the key fields of ${type} do not include id, which node(id:) takes` };
    const node = schema.getQueryType()?.getFields()['node'];
    const argument = node?.args.find((arg) => arg.name === 'id');
    if (!argument) return { whole: 'the schema\'s node field takes no id' };
    const key = fresh('key');
    const selection: FieldNode = { ...field('node'), arguments: [{ kind: Kind.ARGUMENT, name: { kind: Kind.NAME, value: 'id' }, value: variable(key) }], selectionSet: set(keySelections) };
    return { retry: { name, ...texts(build([selection], [definitionOf(key, String(argument.type))])), by: 'node', keys: { [key]: 'id' }, arguments: ['id'], variables: variablesOf() } };
  }
  // The Query field the config's `refetch` names for its type, taking key fields only.
  const way = ways[0]!;
  if (members.length === 1 && 'by' in way && way.by !== 'node') {
    const query = schema.getQueryType();
    const own = query?.getFields()[way.by];
    if (!own) return { whole: `${query?.name ?? 'Query'} has no field ${way.by}` };
    const keys = keyed[0]!.keys;
    const other = own.args.find((arg) => !keys.includes(arg.name));
    if (other) return { whole: `${query!.name}.${way.by} takes ${other.name}, which is not a key field of ${type}` };
    const names = new Map(own.args.map((arg) => [arg.name, fresh(`key_${arg.name}`)]));
    const selection: FieldNode = {
      ...field(way.by),
      arguments: own.args.map((arg) => ({ kind: Kind.ARGUMENT, name: { kind: Kind.NAME, value: arg.name }, value: variable(names.get(arg.name)!) })),
      selectionSet: set(keySelections),
    };
    return {
      retry: {
        name,
        ...texts(build([selection], own.args.map((arg) => definitionOf(names.get(arg.name)!, String(arg.type))))),
        by: way.by,
        keys: Object.fromEntries(own.args.map((arg) => [names.get(arg.name)!, arg.name])),
        arguments: own.args.map((arg) => arg.name),
        variables: variablesOf(),
      },
    };
  }
  const config = ways.find((each): each is { config: string } => 'config' in each);
  return {
    whole: config
      ? `${type} cannot be asked by its key: \`${config.config}\` in the config would let a retry ask the part alone`
      : `${type} cannot be asked by its key: it implements no Node, and the config's refetch names no Query field for it`,
  };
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
