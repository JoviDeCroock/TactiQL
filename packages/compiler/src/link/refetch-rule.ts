/**
 * What is asked again after a mutation, with urql's document cache: the two lists a query's
 * artifact carries for it (`open`, `reads`), and the compiler's version of the run-time rule,
 * by type, for `tactiql print <mutation>`.
 *
 * Every object of a query's response is in one of two kinds of place:
 *
 * - *anchored*: named by the query's own arguments. A root field that takes the type's key
 *   fields and nothing else (`ticket(id:)`, `node(id:)`), a `refetch` entry of the config, or an object an
 *   anchored one links to through a field without arguments (`ticket(id:).assignee`). Which
 *   object is there cannot change without the object that links to it changing, so a result
 *   that returns that object says it.
 * - *open*: anything else that can hold the type: a list of it, a link to it from an object
 *   that is not anchored (`viewer`, `notification.ticket`), a root field that takes the key
 *   and other arguments (`ticket(id:, status:)`, which answers null once the ticket's status
 *   changes). A result cannot say that another object, or none, now stands there.
 *
 * `open` lists the keyed types with an open place: `[Comment] Ticket.comments` for each list
 * that is a field without arguments of a keyed object (with the type's other open places: a
 * result that carries such a list whole can be proven to patch it), `[Ticket]` for a list of
 * any other kind (the root's, one with arguments), `Member from Query.viewer,Ticket.assignee` for a
 * link from objects of those types that nothing anchors, by each object's type and the link's
 * response key (written once for types next to each other that share it: `Actor from
 * ClosedEvent,LabeledEvent.actor`) (where the run time finds the link null: see `nullPlace` in the runtime's rule),
 * `Ticket ticket(status:)` for a root field with
 * other arguments than the key. `reads` lists, per keyed type held anchored, what the query reads there: a field the
 * patch can write (`subject`, `assignee`), or one it never writes, with a mark: arguments
 * (`timeline(first:)`), a list of objects (`watchers[]`), an object without key fields
 * (`address{}`). Key fields and `__typename` are left out: a result's object always has them.
 *
 * Read from the document, so it costs no type checker work.
 */
import type { RefetchOption } from '../analysis/mutation-options.ts';
import {
  getNamedType,
  getNullableType,
  isAbstractType,
  isListType,
  isNonNullType,
  isObjectType,
  Kind,
  parse,
  TypeInfo,
  visit,
  visitWithTypeInfo,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLField,
  type GraphQLOutputType,
  type SelectionSetNode,
} from 'graphql';
import type { SchemaModel } from '../schema/schema.ts';

/** Where a query can hold each keyed type, for the rule and for `tactiql print`. */
/**
 * A keyed type's open places in a query: in a list; linked from places that are not
 * anchored (`from`, the types that link to it); root fields that take its key and other
 * arguments (`filtered`: `ticket(status:)`), which can stop matching it.
 */
export interface OpenPlace {
  list: boolean;
  /**
   * Each list it is in: `Ticket.comments` for a field without arguments of a keyed object,
   * `''` for any other (of the root, with arguments, under an object without key fields).
   */
  readonly lists: Set<string>;
  /**
   * Each list of a keyed object it is in, by the holder's field whatever its arguments, a
   * connection's `edges` and `nodes` by the connection's field (`Issue.labels`): where an
   * insert or a remove names that list, for `tactiql print` (the artifact carries `lists`).
   */
  readonly held: Set<string>;
  readonly from: Set<string>;
  /**
   * Each link of `from`, by the type of the object it is on and its response key
   * (`Customer.activeOrder`, `Customer.orderByCode_63f06fd0` for one with arguments): what the
   * artifact's `open` writes, where the run time looks for the link null. With what `tactiql print`
   * says of it (`Customer.orderByCode(code:)`).
   */
  readonly sites: Map<string, string>;
  readonly filtered: Set<string>;
}

export interface QueryPlaces {
  /** Keyed types with an open place (see `OpenPlace`). */
  readonly open: ReadonlyMap<string, Readonly<OpenPlace>>;
  /** Keyed types held anchored: what the query reads there (see the module comment). */
  readonly reads: ReadonlyMap<string, ReadonlySet<string>>;
  /** Per keyed type held anchored: its fields read there that link to keyed types, with those types (for `tactiql print`). */
  readonly links: ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>;
}

/** The lists as the artifact carries them: sorted, without duplicates, left out when empty. */
export interface CompactPlaces {
  open?: string[];
  reads?: Record<string, string[]>;
}

const sorted = (values: Iterable<string>): string[] => [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/** Whether a field's type has a list anywhere (`[Ticket]`, `[Ticket!]!`). */
function isList(type: GraphQLOutputType): boolean {
  let current: GraphQLOutputType = type;
  while (true) {
    if (isNonNullType(current)) current = current.ofType;
    else return isListType(current);
  }
}

/** An entry of `reads` the patch never writes: a field with arguments, a list of objects, an object without key fields. */
export const unpatched = (entry: string): boolean => /[)\]}]$/.test(entry);

/**
 * Whether the result carries what an entry of `reads` reads of its object, so that no request
 * is needed for it. Three cases, each its own branch:
 *
 * - a field the result does not carry is not, whatever it is: a scalar, a field with arguments, a
 *   link to an object with keys (`author`) or a list of them (`comments[]`) too. The mutation may
 *   have changed it (`addComment { subject { id } }` adds to `comments`), and a cache writes only
 *   what the result carries;
 * - a list of objects is carried only where the result writes it whole (`whole`, see
 *   `wholeLists`: no item has keys). A list of objects with keys is not, even in the result:
 *   the patch writes objects by key and no list of them (the run time's `heldStale` asks it too);
 * - otherwise a field with arguments (`timeline(first:)`) or an object without keys
 *   (`address{}`) is not (the result may carry less of it than a query reads); a scalar or a link
 *   to an object with keys is.
 */
const carriedWhole = (entity: ResultEntities[string], type: string, entry: string, whole: ReadonlySet<string>): boolean => {
  const field = fieldOfEntry(entry);
  if (!entity.fields.includes(field)) return false;
  if (entry === `${field}[]`) return whole.has(`${type}.${field}`);
  return !unpatched(entry);
};

/**
 * The lists a mutation's result carries whole, as `Type.field` (`Issue.reactionGroups`): a field
 * of a keyed object in its `fields` (the compiler lists one there only when every query reads no
 * more of its items than the result selects) whose items, at any depth, have no key fields. The
 * patch writes it as it is, in place of a query's (the run time's `wholeList`). `only`: the types
 * without keys the result has only inside such lists, which it writes with them.
 */
export function wholeLists(schema: SchemaModel, document: string, entities: ResultEntities | undefined): { lists: string[]; only: string[] } {
  const { operation, collect } = selectionsOf(schema, document);
  if (!entities || operation?.operation !== 'mutation' || !schema.mutationType) return { lists: [], only: [] };
  const lists = new Set<string>();
  const inside = new Set<string>();
  const outside = new Set<string>();
  // Whether a keyed type is selected anywhere below (the patch then writes the list by key, not whole).
  const keyedBelow = (owner: string, sets: readonly (SelectionSetNode | undefined)[], seen: Set<string>): boolean => {
    for (const nodes of collect(sets, owner).values()) {
      const field = schema.field(owner, nodes[0]!.name.value);
      if (!field) continue;
      for (const type of schema.possibleTypes(getNamedType(field.type).name)) {
        if (entities[type]?.keys.length) return true;
        if (seen.has(type)) continue;
        if (keyedBelow(type, nodes.map((node) => node.selectionSet), new Set([...seen, type]))) return true;
      }
    }
    return false;
  };
  const visit = (owner: string, sets: readonly (SelectionSetNode | undefined)[], whole: boolean, depth: number) => {
    if (depth > 32) return;
    for (const nodes of collect(sets, owner).values()) {
      const node = nodes[0]!;
      const field = schema.field(owner, node.name.value);
      if (!field) continue;
      const children = nodes.map((each) => each.selectionSet);
      const named = getNamedType(field.type).name;
      const list = !whole && !node.alias && !node.arguments?.length && !!entities[owner]?.keys.length && entities[owner]!.fields.includes(node.name.value) &&
        isList(field.type) && schema.isComposite(named) && !keyedBelow(owner, [{ kind: Kind.SELECTION_SET, selections: nodes }], new Set());
      if (list) lists.add(`${owner}.${node.name.value}`);
      for (const type of schema.possibleTypes(named)) {
        if (!entities[type]?.keys.length) (whole || list ? inside : outside).add(type);
        visit(type, children, whole || list, depth + 1);
      }
    }
  };
  visit(schema.mutationType, [operation.selectionSet], false, 0);
  return { lists: sorted(lists), only: sorted([...inside].filter((type) => !outside.has(type))) };
}

/** The field an entry of `reads` names. */
export const fieldOfEntry = (entry: string): string => /^[_A-Za-z][_0-9A-Za-z]*/.exec(entry)![0];

/** Resolve the operation's fields, including named and inline fragments, for each concrete type. */
function selectionsOf(schema: SchemaModel, document: string) {
  const parsed = parse(document, { noLocation: true });
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of parsed.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
  const operation = parsed.definitions.find((definition) => definition.kind === Kind.OPERATION_DEFINITION);
  /** Whether selections under this type condition apply to an object of `type`. */
  const applies = (condition: string | undefined, type: string) => condition === undefined || condition === type || schema.possibleTypes(condition).includes(type);

  /** The fields these selection sets select on an object of `type`, by response key. */
  const collect = (sets: readonly (SelectionSetNode | undefined)[], type: string) => {
    const fields = new Map<string, FieldNode[]>();
    const visit = (set: SelectionSetNode | undefined, seen: ReadonlySet<string>) => {
      for (const selection of set?.selections ?? []) {
        if (selection.kind === Kind.FIELD) {
          const key = selection.alias?.value ?? selection.name.value;
          fields.set(key, [...(fields.get(key) ?? []), selection]);
        } else if (selection.kind === Kind.INLINE_FRAGMENT) {
          if (applies(selection.typeCondition?.name.value, type)) visit(selection.selectionSet, seen);
        } else {
          const fragment = fragments.get(selection.name.value);
          if (fragment && !seen.has(fragment.name.value) && applies(fragment.typeCondition.name.value, type)) {
            visit(fragment.selectionSet, new Set([...seen, fragment.name.value]));
          }
        }
      }
    };
    for (const set of sets) visit(set, new Set());
    return fields;
  };

  return { operation, collect };
}

/** The first keyed objects on selected paths through a mutation's unkeyed payloads and lists. */
export function mutationResultTypes(schema: SchemaModel, document: string, entities: ResultEntities): string[] {
  return resultTypesOf(schema, document, entities).all;
}

/**
 * Of `mutationResultTypes`, those the result returns only where an interface or union can be
 * one of them (`addComment { subject }`, a `Node`): in the result only when its data has one,
 * as a type reached through a link (`when the result names a User`).
 */
export function abstractResultTypes(schema: SchemaModel, document: string, entities: ResultEntities): string[] {
  const { all, concrete } = resultTypesOf(schema, document, entities);
  return all.filter((type) => !concrete.includes(type));
}

function resultTypesOf(schema: SchemaModel, document: string, entities: ResultEntities): { all: string[]; concrete: string[] } {
  const { operation, collect } = selectionsOf(schema, document);
  if (operation?.operation !== 'mutation' || !schema.mutationType) return { all: [], concrete: [] };
  const types = new Set<string>();
  const concrete = new Set<string>();
  const visit = (owner: string, sets: readonly (SelectionSetNode | undefined)[], certain: boolean) => {
    for (const nodes of collect(sets, owner).values()) {
      const field = schema.field(owner, nodes[0]!.name.value);
      if (!field) continue;
      const named = getNamedType(field.type).name;
      const one = certain && !schema.isAbstract(named);
      for (const type of schema.possibleTypes(named)) {
        if (entities[type]?.keys.length) {
          types.add(type);
          if (one) concrete.add(type);
        } else visit(type, nodes.map((node) => node.selectionSet), one);
      }
    }
  };
  visit(schema.mutationType, [operation.selectionSet], true);
  return { all: sorted(types), concrete: sorted(concrete) };
}

/**
 * The keyed types whose object can take an inserted value's place, as the runtime looks for
 * it: what the mutation's field returns, or a field of that (`addTodo { todo { id } }`), not
 * in a list. Where none is the list's type, `refetch: false` leaves the row a literal, and
 * the list is asked.
 */
export function carriedTypes(schema: SchemaModel, document: string, entities: ResultEntities): string[] {
  const { operation, collect } = selectionsOf(schema, document);
  if (operation?.operation !== 'mutation' || !schema.mutationType) return [];
  const types = new Set<string>();
  const keyed = (type: string) => !!entities[type]?.keys.length;
  for (const nodes of collect([operation.selectionSet], schema.mutationType).values()) {
    const field = schema.field(schema.mutationType, nodes[0]!.name.value);
    if (!field || isListType(getNullableType(field.type))) continue;
    for (const type of schema.possibleTypes(getNamedType(field.type).name)) {
      if (keyed(type)) types.add(type);
      for (const children of collect(nodes.map((node) => node.selectionSet), type).values()) {
        const child = schema.field(type, children[0]!.name.value);
        if (!child || isListType(getNullableType(child.type))) continue;
        for (const each of schema.possibleTypes(getNamedType(child.type).name)) if (keyed(each)) types.add(each);
      }
    }
  }
  return sorted(types);
}

/**
 * The keyed types every result of a mutation names (beside those it returns itself): reached
 * from what it returns through fields that are non-null and not lists, on concrete types
 * (`addTodo { author { id } }` with `author: User!`). A query that can hold one is asked by
 * urql's document cache whatever the data: no "when the result names a User". None where the
 * document has `@include` or `@skip`, which the compiler does not follow here.
 */
export function namedResultTypes(schema: SchemaModel, document: string, entities: ResultEntities): string[] {
  if (/@(include|skip)\b/.test(document)) return [];
  const { operation, collect } = selectionsOf(schema, document);
  if (operation?.operation !== 'mutation' || !schema.mutationType) return [];
  const types = new Set<string>();
  const visit = (owner: string, sets: readonly (SelectionSetNode | undefined)[], top: boolean) => {
    for (const nodes of collect(sets, owner).values()) {
      const field = schema.field(owner, nodes[0]!.name.value);
      // The mutation's own field may be null (its error): what it returns counts as returned, as `mutationResultTypes` has it.
      if (!field || (!top && !isNonNullType(field.type)) || isList(field.type)) continue;
      const named = getNamedType(field.type).name;
      if (schema.isAbstract(named)) continue;
      if (entities[named]?.keys.length && !top) types.add(named);
      visit(named, nodes.map((node) => node.selectionSet), false);
    }
  };
  visit(schema.mutationType, [operation.selectionSet], true);
  return sorted(types);
}

/**
 * Where a mutation's result holds the object an `insert` of a list of `type` is confirmed by
 * (see `reconciled` in the runtime's optimistic.ts): the root field's value when it can be one,
 * or a field of an unkeyed payload wrapper (`createThread { thread }`), by response keys. `when`
 * is the condition under which the result has one, where each place can be null
 * (`createThread.thread is not null`); none where one cannot be. A type held in a list, or not
 * found, has no entry: the runtime asks the list again, as before.
 */
export function insertedAt(
  schema: SchemaModel,
  document: string,
  types: readonly string[],
  keyFieldsOf: (type: string) => readonly string[],
): Record<string, { readonly paths: readonly (readonly string[])[]; readonly when?: string }> {
  const { operation, collect } = selectionsOf(schema, document);
  const out: Record<string, { paths: string[][]; when?: string }> = {};
  if (operation?.operation !== 'mutation' || !schema.mutationType) return out;
  const related = (a: string, b: string) => a === b || schema.possibleTypes(a).includes(b) || schema.possibleTypes(b).includes(a);
  for (const type of types) {
    const paths: string[][] = [];
    let nullable = true;
    let unknown = false;
    for (const [key, nodes] of collect([operation.selectionSet], schema.mutationType)) {
      const field = schema.field(schema.mutationType, nodes[0]!.name.value);
      if (!field) continue;
      const named = getNamedType(field.type).name;
      if (related(named, type)) {
        if (isList(field.type)) unknown = true;
        else {
          paths.push([key]);
          if (isNonNullType(field.type)) nullable = false;
        }
        continue;
      }
      // A payload wrapper: an object without key fields, whose fields hold the object.
      if (schema.isAbstract(named) || keyFieldsOf(named).length) continue;
      for (const [inner, below] of collect(nodes.map((node) => node.selectionSet), named)) {
        const wrapped = schema.field(named, below[0]!.name.value);
        if (!wrapped || !related(getNamedType(wrapped.type).name, type)) continue;
        if (isList(wrapped.type)) unknown = true;
        else {
          paths.push([key, inner]);
          if (isNonNullType(field.type) && isNonNullType(wrapped.type)) nullable = false;
        }
      }
    }
    if (unknown || !paths.length) continue;
    out[type] = { paths, ...(nullable ? { when: `${paths.map((path) => path.join('.')).join(' or ')} is not null` } : {}) };
  }
  return out;
}

/**
 * The open and anchored places of a query's document. `keyFieldsOf` is how the runtime
 * identifies objects (the artifact's key fields); `refetch` the config's root fields by type.
 */
export function queryPlaces(
  schema: SchemaModel,
  document: string,
  keyFieldsOf: (type: string) => readonly string[],
  refetch: Readonly<Record<string, string>> = {},
): QueryPlaces {
  const open = new Map<string, OpenPlace>();
  const reads = new Map<string, Set<string>>();
  const links = new Map<string, Map<string, string[]>>();
  const { operation, collect } = selectionsOf(schema, document);
  const root = schema.schema.getQueryType();
  if (!operation || operation.operation !== 'query' || !root) return { open, reads, links };

  const keyed = (type: string) => keyFieldsOf(type).length > 0;
  const concrete = (type: string): string[] => (schema.isAbstract(type) ? [...schema.possibleTypes(type)] : [type]);
  /**
   * Whether a root field names the object of `type` by the query's own arguments: it
   * returns one object and takes the type's key fields and nothing else (an argument named
   * and typed as a key field), or is the config's `refetch` field for the type. A root field
   * that takes the key and other arguments (a filter, a flag, a version) can answer null, or
   * another object, after the object changes: `filtered` is it with those arguments
   * (`ticket(status:)`), an open place.
   */
  const rootPlace = (definition: GraphQLField<unknown, unknown>, nodes: readonly FieldNode[], type: string): { anchored: boolean; filtered?: string } => {
    if (refetch[type] === definition.name) return { anchored: true };
    if (isList(definition.type)) return { anchored: false };
    const passed = new Set(nodes.flatMap((node) => node.arguments?.map((argument) => argument.name.value) ?? []));
    const keys = keyFieldsOf(type);
    if (!definition.args.length || !keys.length || !keys.every((key) => passed.has(key))) return { anchored: false };
    const others = definition.args.filter((argument) => {
      const own = schema.field(type, argument.name);
      return !(keys.includes(argument.name) && !!own && !own.args.length && getNamedType(own.type).name === getNamedType(argument.type).name);
    });
    if (!others.length) return { anchored: true };
    return { anchored: false, filtered: `${definition.name}(${sorted(others.map((argument) => argument.name)).map((name) => `${name}:`).join('')})` };
  };

  /**
   * `listed`: an object without key fields in a list (a connection's edge): the keyed objects it links to are items of the list.
   * `via`: the field of the keyed object above the objects without key fields on the way here (`Issue.labels` down to a connection's edges).
   */
  const walk = (type: string, sets: readonly (SelectionSetNode | undefined)[], anchored: boolean, depth: number, listed = false, via?: string) => {
    // A selection is finite; a depth this large is a document nobody writes.
    if (depth > 64) return;
    const object = schema.type(type);
    if (!object || !isObjectType(object)) return;
    const atRoot = depth === 0;
    const own = anchored && keyed(type) ? reads.get(type) ?? new Set<string>() : undefined;
    if (own && !reads.has(type)) reads.set(type, own);
    for (const [key, nodes] of collect(sets, type)) {
      const name = nodes[0]!.name.value;
      if (name === '__typename') continue;
      const definition = object.getFields()[name];
      if (!definition) continue;
      const named = getNamedType(definition.type);
      const composite = isObjectType(named) || isAbstractType(named);
      const list = isList(definition.type);
      const args = sorted(new Set(nodes.flatMap((node) => node.arguments?.map((argument) => argument.name.value) ?? [])));
      if (own && !(keyFieldsOf(type).includes(name) && !args.length)) {
        const children = composite ? concrete(named.name) : [];
        const entry = args.length ? `${name}(${args.map((arg) => `${arg}:`).join('')})`
          : composite && list ? `${name}[]`
            : composite && !children.every(keyed) ? `${name}{}`
              : name;
        own.add(entry);
        if (composite && entry === name) {
          let byField = links.get(type);
          if (!byField) links.set(type, (byField = new Map()));
          byField.set(name, children);
        }
      }
      if (!composite) continue;
      for (const child of concrete(named.name)) {
        const childSets = nodes.map((node) => node.selectionSet);
        if (!keyed(child)) {
          walk(child, childSets, false, depth + 1, list || (listed && !keyed(type)), keyed(type) && !atRoot ? `${type}.${name}` : via);
          continue;
        }
        const root = atRoot ? rootPlace(definition, nodes, child) : undefined;
        const childAnchored = root ? root.anchored : !!own && !list && !args.length;
        if (!childAnchored) {
          let place = open.get(child);
          if (!place) open.set(child, (place = { list: false, lists: new Set(), held: new Set(), from: new Set(), sites: new Map(), filtered: new Set() }));
          if (list || (listed && !keyed(type))) {
            place.list = true;
            place.lists.add(list && !atRoot && !args.length && keyed(type) ? `${type}.${name}` : '');
            const holder = list && !atRoot && keyed(type) ? `${type}.${name}` : !keyed(type) ? via : undefined;
            if (holder) place.held.add(holder);
          }
          else if (root?.filtered) place.filtered.add(root.filtered);
          else {
            place.from.add(type);
            place.sites.set(`${type}.${key}`, `${type}.${args.length ? `${name}(${args.map((arg) => `${arg}:`).join('')})` : name}`);
          }
        }
        walk(child, childSets, childAnchored, depth + 1);
      }
    }
  };
  walk(root.name, [operation.selectionSet], false, 0);
  return { open, reads, links };
}

/**
 * A feed's pages operation: the arguments of the fields down to its list (`lists`, by response
 * key, as `pageLists` finds them), what its membership depends on as far as the compiler can
 * know (a filter such as `status`, the paging arguments, a `node(id:)` on the way). The run
 * time never takes a field named here as stable (`stableUnder`).
 */
export function pagedArguments(document: string, lists: readonly (readonly string[])[]): string[] {
  const parsed = parse(document, { noLocation: true });
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of parsed.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
  const operation = parsed.definitions.find((definition) => definition.kind === Kind.OPERATION_DEFINITION);
  const out = new Set<string>();
  /** The fields with this response key in these selection sets, fragments included. */
  const fieldsAt = (sets: readonly (SelectionSetNode | undefined)[], key: string): FieldNode[] => {
    const found: FieldNode[] = [];
    const visit = (set: SelectionSetNode | undefined, seen: ReadonlySet<string>) => {
      for (const selection of set?.selections ?? []) {
        if (selection.kind === Kind.FIELD) {
          if ((selection.alias?.value ?? selection.name.value) === key) found.push(selection);
        } else if (selection.kind === Kind.INLINE_FRAGMENT) visit(selection.selectionSet, seen);
        else {
          const fragment = fragments.get(selection.name.value);
          if (fragment && !seen.has(fragment.name.value)) visit(fragment.selectionSet, new Set([...seen, fragment.name.value]));
        }
      }
    };
    for (const set of sets) visit(set, new Set());
    return found;
  };
  for (const path of lists) {
    let sets: (SelectionSetNode | undefined)[] = operation && operation.kind === Kind.OPERATION_DEFINITION ? [operation.selectionSet] : [];
    for (const key of path) {
      const fields = fieldsAt(sets, key);
      for (const field of fields) for (const argument of field.arguments ?? []) out.add(argument.name.value);
      sets = fields.map((field) => field.selectionSet);
    }
  }
  return sorted(out);
}

/**
 * The links of an `open` entry, sorted by the type each is on, a key written once after the
 * types next to each other that hold the link under it (`AssignedEvent,ClosedEvent.actor`, not
 * `AssignedEvent.actor,ClosedEvent.actor`): a link the members of a union share costs its key
 * once, not once per member. The run time's `linkFrom` reads it back.
 */
function linkSites(sites: Iterable<string>): string {
  const out: string[] = [];
  let previous: string | undefined;
  for (const site of sorted(sites)) {
    const dot = site.indexOf('.');
    const key = site.slice(dot + 1);
    if (key === previous) out[out.length - 1] = `${out.at(-1)!.slice(0, -key.length - 1)},${site}`;
    else out.push(site);
    previous = key;
  }
  return out.join(',');
}

/** The lists as an artifact carries them. */
export function compactPlaces(places: QueryPlaces): CompactPlaces {
  const out: CompactPlaces = {};
  const open = sorted(places.open.keys()).flatMap((type) => {
    const place = places.open.get(type)!;
    // A list the run time cannot pin down asks whatever else holds the type: the type alone says so.
    if (place.list && place.lists.has('')) return [`[${type}]`];
    return [
      ...sorted(place.lists).map((list) => `[${type}] ${list}`),
      // Each link by the type it is on and its response key: the types of `from`, in their order.
      ...(place.sites.size ? [`${type} from ${linkSites(place.sites.keys())}`] : []),
      ...sorted(place.filtered).map((field) => `${type} ${field}`),
    ];
  });
  if (open.length) out.open = open;
  // A type it reads nothing of but the key (`ticket(id:) { id }`, `assignee { id }`) is read
  // too, of no field: without it the run time could not tell where the query holds it, and
  // would ask the query after every result of the type (`holds Ticket`).
  const reads = sorted(places.reads.keys());
  if (reads.length) out.reads = Object.fromEntries(reads.map((type) => [type, sorted(places.reads.get(type)!)]));
  return out;
}

/** What `tactiql print <mutation>` says of one query. */
export interface AfterMutation {
  /** The query. */
  readonly query: string;
  /** `patched`: nothing asked; `asked`: asked again (`why` says when and why). */
  readonly outcome: 'patched' | 'asked';
  /** Each reason it is asked again, in the words of the request log's `cause.rule`, with when. */
  readonly why: readonly { readonly rule: string; readonly when?: string; readonly type: string }[];
  /**
   * The types the query would no longer be asked again for if links in the result stopped
   * counting as returned (a possible future rule): set when every reason is such a type.
   */
  readonly onlyLinked?: readonly string[];
  /**
   * Patched: links of the objects it holds that the result can set, over another object or
   * over null, to an object it carries less of than the query reads there (`Ticket.assignee`,
   * when the result selects `assignee { id }`): the run time asks again when it does.
   * (Set to the object the query already has there, or over null to one the result carries
   * whole, the patch shows it.)
   */
  readonly unlessMoved?: readonly string[];
  /**
   * A feed asked again for its list alone: the fields the result changes, which its
   * `startPages(..., { stableUnder })` would have to name for it to be left alone; or the
   * ones it is paged by (`pagedBy`), which no `stableUnder` makes stable.
   */
  readonly feed?: ({ readonly stableUnder: readonly string[]; readonly declared?: FeedStable | undefined } | { readonly pagedBy: readonly string[] }) & {
    /** A query's list, with the `stableUnder` its definition declares (not a feed's pages): the words say `a query`. */
    readonly list?: true | undefined;
  };
  /**
   * Asked: types the result returns only where an interface or union can be one, of which the
   * query reads only fields the result could carry for it, as it does where the mutation's
   * code narrows to that type (see `forTheCache` in operation-link.ts): narrowed, it would be updated.
   */
  readonly narrow?: readonly string[];
}

/**
 * Whether the query holds a type in a list the artifact names by the type alone (`[Todo]`: one of
 * the root, one with arguments, one under an object without key fields; see `compactPlaces`):
 * the list a query's `stableUnder` can leave alone (see `stays` in the runtime's rule).
 */
export const rootList = (places: QueryPlaces | undefined, type: string): boolean => {
  const place = places?.open.get(type);
  return !!place?.list && place.lists.has('');
};

/** The cache the project runs on: urql's document cache, or Graphcache (a normalized one). */
export type MutationCache = 'document' | 'graphcache';

/** A feed's `stableUnder` as its `startPages()` call writes it (`none`: it has none); unset where the compiler cannot read it. */
export type FeedStable = readonly string[] | 'none';

/**
 * What a feed asked for its list alone says (see `stays` in the runtime's rule): definite where
 * its call writes its `stableUnder` (none: asked as any list), else the data decides.
 */
export function feedNote(feed: NonNullable<AfterMutation['feed']>): { readonly may: boolean; readonly text: string; readonly when?: string } {
  // A query's list says it in a feed's words, of its list.
  const [a, loaded, shows] = feed.list ? ['a query', 'its list does not hold', 'the list shows'] : ['a feed', 'the feed has not loaded', 'the feed shows'];
  if ('pagedBy' in feed) return { may: false, text: feed.list ? `a query whose list is filtered by ${feed.pagedBy.join(', ')}: asked whatever its stableUnder says` : `a feed paged by ${feed.pagedBy.join(', ')}: asked whatever its stableUnder says` };
  const fields = feed.stableUnder.join(', ');
  const declared = feed.declared;
  if (declared === 'none') return { may: false, text: `${a} without stableUnder: one naming ${fields} would leave it alone` };
  if (declared) {
    const missing = feed.stableUnder.filter((field) => !declared.includes(field));
    if (missing.length) {
      const when = `when the result has an item ${loaded}, or its ${missing.join(' or ')} is not what ${shows}`;
      return { may: true, when, text: `${a} whose stableUnder does not name ${missing.join(', ')}: asked ${when}` };
    }
    const when = `when the result has an item ${loaded}`;
    return { may: true, when, text: `${a} whose stableUnder names ${fields}: asked ${when}` };
  }
  return { may: true, when: `unless its stableUnder names ${fields}`, text: `a feed: left alone where its stableUnder names what of ${fields} the mutation changes` };
}

/** The keyed objects a mutation's result can hold, as its artifact lists them. */
export type ResultEntities = Readonly<Record<string, { readonly keys: readonly string[]; readonly fields: readonly string[] }>>;

/**
 * Whether a keyed object of a result counts as returned: every one does in this version,
 * nested ones too (`setStatus { assignee { id } }` returns a Member). The one predicate to
 * change if links stop counting; the run time has the same (`countsAsReturned`).
 */
export const countsAsReturned = (_type: string, _entity: ResultEntities[string]): boolean => true;

/** `Ticket` → `the ticket`, for the line `asked again when it holds the ticket`. */
const theObject = (type: string) => `the ${type.charAt(0).toLowerCase()}${type.slice(1)}`;

/** The condition on a type the result holds only where its data has one; the request log's `skipped` says `the result names no Member` otherwise. */
const resultNames = (type: string) => `when the result names ${/^[AEIO]/.test(type) ? 'an' : 'a'} ${type}`;

/** The condition on a link to an object the result only names: asked where the query does not hold that one already. */
const heldNames = (type: string) => `when the result names another ${type} than it holds`;

/**
 * The rule by type, for each query that can hold a type of the mutation's result (urql's
 * document cache asks no other query again): what the run time decides when the query holds
 * the result's objects. A query that holds none of them where it reads them (a ticket query
 * mounted on another id) is not asked again at run time either.
 */
export function afterMutation(
  entities: ResultEntities | undefined,
  typenames: readonly string[],
  queries: readonly { readonly name: string; readonly typenames: readonly string[]; readonly places?: QueryPlaces | undefined; readonly pagedBy?: readonly string[] | undefined; readonly stableUnder?: FeedStable | undefined; readonly listedBy?: readonly string[] | undefined }[],
  directResultTypes: readonly string[] = [],
  namedTypes: readonly string[] = [],
  abstractTypes: readonly string[] = [],
  itemFields: (query: string, type: string) => readonly string[] | undefined = () => undefined,
  whole: { readonly lists: readonly string[]; readonly only: readonly string[] } = { lists: [], only: [] },
): AfterMutation[] {
  const onlyLinked = (type: string, entity: ResultEntities[string]): boolean =>
    !directResultTypes.includes(type) && entity.fields.every((name) => entity.keys.includes(name));
  const wholeSet = new Set(whole.lists);
  // The result's own types: the call's options add theirs to `entities` (an insert's parent
  // object), which the result does not return, and the run time goes by the result's data.
  const returned = Object.entries(entities ?? {}).filter(([type, entity]) => typenames.includes(type) && entity.keys.length && countsAsReturned(type, entity));
  // Without a keyed object the rule does not apply: every query of its types is asked again, as before.
  if (!returned.length) return [];
  // The patch writes nothing of an object without key fields (but inside a list it writes whole): a query that can hold its type is asked again.
  const unkeyed = typenames.filter((type) => !entities?.[type]?.keys.length && !whole.only.includes(type));
  const out: AfterMutation[] = [];
  for (const query of queries) {
    if (![...returned.map(([type]) => type), ...unkeyed].some((type) => query.typenames.includes(type))) continue;
    const why: { rule: string; when?: string; type: string }[] = [];
    const places = query.places;
    for (const type of unkeyed) if (query.typenames.includes(type)) why.push({ rule: `${type} has no key fields`, type });
    for (const [type, entity] of returned) {
      if (!query.typenames.includes(type)) continue;
      const open = places?.open.get(type);
      // A type the mutation does not return itself (`assignee`'s Member) is in the result only
      // when its data has one: urql's document cache asks by the types it finds there.
      // One every result names (a non-null link of what it returns) is there whatever the data.
      // So is one it returns only where an interface or union can be one (`subject: Node`).
      const named = directResultTypes.length && (!directResultTypes.includes(type) || abstractTypes.includes(type)) && !namedTypes.includes(type) ? { when: resultNames(type) } : {};
      if (!places) {
        why.push({ rule: `returns ${type}`, type, ...named });
        continue;
      }
      if (open?.list) why.push({ rule: `list of ${type}`, type, ...named });
      else if (open) {
        // Links alone, to an object the result only names: the run time leaves them where the
        // query already holds the object it names (no link moved; see `heldAlready` there).
        const held = !open.filtered.size && onlyLinked(type, entity) ? { when: heldNames(type) } : named;
        if (open.from.size) why.push({ rule: `link to ${type} from ${sorted(open.from).join(', ')}`, type, ...held });
        for (const field of sorted(open.filtered)) why.push({ rule: `${field} may stop matching`, type, ...named });
      }
      if (open) continue;
      const read = places.reads.get(type);
      // A nested key-only link identifies its target. A directly returned object can have changed.
      if (!read || onlyLinked(type, entity)) continue;
      const when = `when it holds ${theObject(type)}`;
      for (const entry of sorted(read)) {
        if (!carriedWhole(entity, type, entry, wholeSet)) why.push({ rule: `reads ${type}.${entry}`, when, type });
      }
    }
    if (!why.length) {
      // A link the result sets to an object it carries less of than the query reads there shows what it lacks.
      const moved = places ? returned.flatMap(([type, entity]) => onlyLinked(type, entity) ? [] : [...(places.links.get(type) ?? [])]
        .filter(([field, targets]) => entity.fields.includes(field) && targets.some((target) => {
          const read = places.reads.get(target);
          return !!read?.size && (!entities?.[target] || [...read].some((entry) => !carriedWhole(entities[target]!, target, entry, wholeSet)));
        }))
        .map(([field]) => `${type}.${field}`)) : [];
      out.push({ query: query.name, outcome: 'patched', why, ...(moved.length ? { unlessMoved: sorted(new Set(moved)) } : {}) });
      continue;
    }
    // The reasons that hold whatever object the query holds: a read of an object it may not hold is no request a
    // stricter rule would save where it does not hold it (`places_WatchersQuery` after setStatus(t2): `list of Member` alone).
    const always = why.filter((each) => !each.when?.startsWith('when it holds'));
    const linked = [...new Set(always.map((each) => each.type))];
    const onlyLinks = linked.length > 0 && linked.every((type) => !!entities?.[type] && onlyLinked(type, entities[type]));
    const narrow = why.every((each) => each.when) ? sorted(new Set(why.filter((each) => abstractTypes.includes(each.type)).map((each) => each.type)))
      .filter((type) => why.filter((each) => each.type === type).every((each) => each.when?.startsWith('when it holds') && each.rule.startsWith(`reads ${type}.`) && !unpatched(each.rule.slice(`reads ${type}.`.length)))) : [];
    out.push({
      query: query.name, outcome: 'asked', why, ...(onlyLinks ? { onlyLinked: linked } : {}), ...(narrow.length ? { narrow } : {}),
      // A query's list with the stableUnder its definition declares is decided as a feed's pages are.
      ...feedOf(query.pagedBy ?? query.listedBy, why, entities, onlyLinked, query.stableUnder, (type) => itemFields(query.name, type), !query.pagedBy && query.listedBy ? places : undefined),
    });
  }
  return out;
}

/**
 * The rule with Graphcache, a normalized cache (`heldStale` in the runtime's rule): it writes
 * what the result carries of an object into every query that holds it, and keeps the old value
 * of each field it does not carry. A query that can hold a type of the result and selects a field
 * of it the result does not carry (`selections`: what the query selects on the type, wherever it
 * holds one) is asked again once when it holds the object; otherwise it is updated from the
 * result. That includes a list or a link to objects with keys (`reads Issue.comments[]`): the
 * mutation may have added to the list or moved the link, and the cache writes only what the
 * result carries (see `carriedWhole`). What the cache does follow itself is a link or a list the
 * result does carry: it asks a query whose data it no longer has whole.
 */
export function afterMutationGraphcache(
  entities: ResultEntities | undefined,
  typenames: readonly string[],
  queries: readonly { readonly name: string; readonly typenames: readonly string[]; readonly places?: QueryPlaces | undefined }[],
  directResultTypes: readonly string[],
  abstractTypes: readonly string[],
  selections: (query: string, type: string) => readonly string[] | undefined,
  whole: { readonly lists: readonly string[] } = { lists: [] },
): AfterMutation[] {
  const onlyLinked = (type: string, entity: ResultEntities[string]): boolean =>
    !directResultTypes.includes(type) && entity.fields.every((name) => entity.keys.includes(name));
  const wholeSet = new Set(whole.lists);
  const returned = Object.entries(entities ?? {}).filter(([type, entity]) => typenames.includes(type) && entity.keys.length && countsAsReturned(type, entity));
  const out: AfterMutation[] = [];
  for (const query of queries) {
    const held = returned.filter(([type]) => query.typenames.includes(type));
    if (!held.length) continue;
    const why: { rule: string; when: string; type: string }[] = [];
    for (const [type, entity] of held) {
      // A root field that takes the key and other arguments can stop matching the object: the cache keeps the link.
      for (const field of sorted(query.places?.open.get(type)?.filtered ?? [])) why.push({ rule: `${field} may stop matching`, when: `when it holds ${theObject(type)}`, type });
      // A null link or an empty list holds nothing the result writes: the cache does not read the
      // query again (the run time's `nullPlace`), unless the result carries the place itself.
      for (const open of nullPlacesOf(query.places, type, returned)) why.push({ ...open, type });
      // A nested key-only link identifies its target: the cache writes nothing of it.
      if (onlyLinked(type, entity)) continue;
      for (const entry of selections(query.name, type) ?? []) {
        if (!carriedWhole(entity, type, entry, wholeSet)) why.push({ rule: `reads ${type}.${entry}`, when: `when it holds ${theObject(type)}`, type });
      }
    }
    if (!why.length) {
      out.push({ query: query.name, outcome: 'patched', why });
      continue;
    }
    // Narrowed in the code, the result would carry the fields it can for these types (see `forTheCache` in operation-link.ts).
    // A null link or an empty list is asked whatever the result carries: narrowing changes the reads alone.
    const reads = (type: string) => why.filter((each) => each.type === type && !each.rule.startsWith('list of ') && !each.rule.startsWith('link to '));
    const narrow = sorted(new Set(why.map((each) => each.type))).filter((type) => abstractTypes.includes(type) && reads(type).length > 0 &&
      reads(type).every((each) => each.rule.startsWith(`reads ${type}.`) && !unpatched(each.rule.slice(`reads ${type}.`.length))));
    out.push({ query: query.name, outcome: 'asked', why, ...(narrow.length ? { narrow } : {}) });
  }
  return out;
}

/**
 * The open places of a type a query is asked for under Graphcache where it shows no object of the
 * type (the run time's `nullPlace`), each in its words (`list of Order`, `link to Order from
 * Query`) and when: a list of a keyed object's field when it holds none (`when it shows no Order
 * in Customer.orders`: empty), a link when it holds none (`when it shows no Order at
 * Customer.activeOrder`: null), a list the run time cannot find in the data (the root's, one with
 * arguments) when the query holds no object of the type. A place the result writes itself (an
 * object it returns of a type the place hangs from, carrying the list's field or a link to the
 * type) is left out.
 */
function nullPlacesOf(places: QueryPlaces | undefined, type: string, returned: readonly (readonly [string, ResultEntities[string]])[]): { rule: string; when: string }[] {
  const open = places?.open.get(type);
  if (!open) return [];
  const entity = (holder: string) => returned.find(([each]) => each === holder)?.[1];
  if (open.list && open.lists.has('')) return [{ rule: `list of ${type}`, when: `when it holds no ${type}` }];
  const out: { rule: string; when: string }[] = [];
  const lists = sorted(open.lists).filter((list) => {
    const dot = list.indexOf('.');
    return !entity(list.slice(0, dot))?.fields.includes(list.slice(dot + 1));
  });
  if (lists.length) out.push({ rule: `list of ${type}`, when: `when it shows no ${type} in ${lists.join(' or ')}` });
  if (!open.from.size) return out;
  const written = [...open.from].some((holder) => entity(holder)?.fields.some((field) => places!.links.get(holder)?.get(field)?.includes(type)));
  if (!written) out.push({ rule: `link to ${type} from ${sorted(open.from).join(', ')}`, when: `when it shows no ${type} at ${sorted(new Set(open.sites.values())).join(' or ')}` });
  return out;
}

/**
 * A feed's pages asked again for their list alone (see `stays` in the runtime's rule): the
 * fields of the result's items its `stableUnder` would have to name, or those it is paged by.
 */
function feedOf(
  pagedBy: readonly string[] | undefined,
  why: readonly { readonly rule: string; readonly type: string }[],
  entities: ResultEntities | undefined,
  onlyLinked: (type: string, entity: ResultEntities[string]) => boolean,
  declared?: FeedStable | undefined,
  itemFields: (type: string) => readonly string[] | undefined = () => undefined,
  list?: QueryPlaces | undefined,
): Pick<AfterMutation, 'feed'> {
  if (!pagedBy) return {};
  const items = new Set(why.filter((reason) => reason.rule === `list of ${reason.type}`).map((reason) => reason.type));
  // A link from its items alone, to an object the result only names: held as an anchored one once the items stay.
  const fromItems = (reason: { readonly rule: string; readonly type: string }) => {
    const from = reason.rule.startsWith(`link to ${reason.type} from `) ? reason.rule.slice(`link to ${reason.type} from `.length) : undefined;
    const entity = entities?.[reason.type];
    return !!from && items.has(from) && (!entity || onlyLinked(reason.type, entity));
  };
  if (!items.size || !why.every((reason) => items.has(reason.type) || fromItems(reason))) return {};
  // A query's list: only one the artifact names by its type alone (`[Todo]`, see `rootList`), as the run time's `stays` takes it.
  if (list && [...items].some((type) => !rootList(list, type))) return {};
  const fields = new Set<string>();
  for (const type of items) {
    const entity = entities?.[type];
    // An item the result carries only the key of (named, or returned with only its key) is asked as before.
    if (!entity || entity.fields.every((name) => entity.keys.includes(name))) return {};
    for (const field of entity.fields) if (!entity.keys.includes(field)) fields.add(field);
    // Without a stableUnder the result carries none of what the feed shows of its items; with
    // one, it would (see `carriedFields`), and they would have to be stable too.
    if (declared === 'none') for (const field of itemFields(type) ?? []) if (!entity.keys.includes(field)) fields.add(field);
  }
  const paged = sorted([...fields].filter((field) => pagedBy.includes(field)));
  const marked = list ? { list: true as const } : {};
  return { feed: paged.length ? { pagedBy: paged, ...marked } : { stableUnder: sorted(fields), ...(declared ? { declared } : {}), ...marked } };
}

/**
 * What a mutation's result carries for other queries with urql's document cache, by type: for
 * each query the rule asks again only because the result lacks fields it reads of an object it
 * holds by key (`reads Todo.text` when it holds the todo), those fields. None for a query asked
 * again whatever the result carries (a list of the type, a link from an object not reached by
 * key), nor of a type it reads with arguments or as a list there (asked when it holds that
 * object all the same). Carried, they leave that query alone, or asked only on a condition of
 * the data (`when the result names a User`).
 */
export function carriedFields(
  rows: readonly AfterMutation[],
  itemFields: (query: string, type: string) => readonly string[] | undefined = () => undefined,
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const carry = (type: string, field: string) => {
    let fields = out.get(type);
    if (!fields) out.set(type, (fields = new Set()));
    fields.add(field);
  };
  for (const row of rows) {
    // A feed asked for its list alone, which its `stableUnder` can leave alone: only where the
    // result carries every field it shows of the items it holds (see `stays` in the runtime).
    if (row.outcome === 'asked' && row.feed && 'stableUnder' in row.feed && row.feed.declared !== 'none') {
      const items = [...new Set(row.why.filter((reason) => reason.rule === `list of ${reason.type}`).map((reason) => reason.type))];
      const fields = items.map((type) => itemFields(row.query, type));
      if (fields.every((each) => each !== undefined)) items.forEach((type, index) => fields[index]!.forEach((field) => carry(type, field)));
      continue;
    }
    if (row.outcome !== 'asked' || row.why.some((reason) => !reason.when)) continue;
    const entries = row.why
      .filter((reason) => reason.when?.startsWith('when it holds') && reason.rule.startsWith(`reads ${reason.type}.`))
      .map((reason) => ({ type: reason.type, entry: reason.rule.slice(`reads ${reason.type}.`.length) }));
    const stuck = new Set(entries.filter(({ entry }) => unpatched(entry)).map(({ type }) => type));
    for (const { type, entry } of entries) if (!stuck.has(type)) carry(type, fieldOfEntry(entry));
  }
  return out;
}

/**
 * Whether a query is asked for its list alone though its author wrote a `stableUnder` that names
 * every field this mutation's own result has of its items: carrying the rest of what the list
 * shows leaves it alone. One that names fewer is asked whatever is carried when those change.
 * `starts`: what the `startPages()` calls of a feed definition declare, by the query's name.
 */
export function declaredStable(row: AfterMutation, starts: ReadonlyMap<string, readonly (readonly string[])[]>): boolean {
  if (row.outcome !== 'asked' || !row.feed || !('stableUnder' in row.feed)) return false;
  const { declared, stableUnder } = row.feed;
  const written = declared === undefined ? starts.get(row.query) ?? [] : declared === 'none' ? [] : [declared as readonly string[]];
  return written.some((fields) => stableUnder.every((field) => fields.includes(field)));
}

/**
 * What a query selects on objects of `type`, wherever it holds one (a list's items too), key
 * fields and `__typename` aside, in the words of `reads`: `text`, `timeline(first:)` (a field with
 * arguments), `comments[]` (a list of objects), `address{}` (an object without key fields).
 * Undefined for a document without an operation.
 */
export function selectionsOn(schema: SchemaModel, document: string, type: string, keyFieldsOf: (type: string) => readonly string[]): string[] | undefined {
  const { operation, collect } = selectionsOf(schema, document);
  const root = schema.schema.getQueryType();
  if (!operation || !root) return undefined;
  const out = new Set<string>();
  const seen = new Set<string>();
  const walk = (owner: string, sets: readonly (SelectionSetNode | undefined)[], depth: number) => {
    if (depth > 64) return;
    for (const nodes of collect(sets, owner).values()) {
      const name = nodes[0]!.name.value;
      const field = schema.field(owner, name);
      if (!field || name.startsWith('__')) continue;
      const named = getNamedType(field.type).name;
      const composite = !!schema.type(named) && !isScalarLike(schema, named);
      if (owner === type && !keyFieldsOf(type).includes(name)) {
        const args = sorted(new Set(nodes.flatMap((node) => node.arguments?.map((argument) => argument.name.value) ?? [])));
        // An alias is the compiler's, for a field read with arguments: the run time sees the alias.
        const aliased = nodes.some((node) => (node.alias?.value ?? name) !== name);
        out.add(args.length || aliased ? `${name}(${args.map((arg) => `${arg}:`).join('')})`
          : composite && isList(field.type) ? `${name}[]`
            : composite && !keyFieldsOf(named).length ? `${name}{}`
              : name);
      }
      if (!composite) continue;
      for (const each of schema.possibleTypes(named)) {
        const at = `${depth}:${each}:${name}`;
        if (seen.has(at)) continue;
        seen.add(at);
        walk(each, nodes.map((node) => node.selectionSet), depth + 1);
      }
    }
  };
  walk(root.name, [operation.selectionSet], 0);
  return sorted(out);
}

/**
 * The fields a query selects on objects of `type`, as the result would have to carry them for
 * a feed to keep its items (key fields and `__typename` aside); none where one of them is a
 * field the result's patch never writes (with arguments, a list of objects, an object without
 * key fields).
 */
export function selectedOn(schema: SchemaModel, document: string, type: string, keyFieldsOf: (type: string) => readonly string[]): string[] | undefined {
  const all = selectionsOn(schema, document, type, keyFieldsOf);
  return all?.some(unpatched) ? undefined : all;
}

const isScalarLike = (schema: SchemaModel, name: string): boolean => {
  const type = schema.type(name);
  return !!type && !isObjectType(type) && !isAbstractType(type);
};

/** `a Bot`, `an EnterpriseUserAccount`. */
const named = (type: string) => `${/^[AEIO]/.test(type) ? 'an' : 'a'} ${type}`;

/**
 * The clauses on each member of an interface or union the result may name, with the same rule
 * but for the member (`when the result names a Bot: link to Bot from Issue`, the same for a User):
 * one clause, `when the result names a Bot or a User: link to it from Issue`.
 */
function mergeNamed<R extends { readonly rule: string; readonly when?: string | undefined; readonly type: string }>(why: readonly R[]): R[] {
  const out: R[] = [];
  const groups = new Map<string, { types: string[]; index: number }>();
  for (const reason of why) {
    const at = new RegExp(`\\b${reason.type}\\b`);
    if (reason.when !== resultNames(reason.type) || !at.test(reason.rule)) {
      out.push(reason);
      continue;
    }
    const template = reason.rule.replace(at, '\u0000');
    const group = groups.get(template);
    if (group) group.types.push(reason.type);
    else {
      groups.set(template, { types: [reason.type], index: out.length });
      out.push(reason);
    }
  }
  for (const [template, { types, index }] of groups) {
    if (types.length < 2) continue;
    const listed = `${types.slice(0, -1).map(named).join(', ')} or ${named(types.at(-1)!)}`;
    out[index] = { ...out[index]!, when: `when the result names ${listed}`, rule: template.replace('\u0000', 'it') };
  }
  return out;
}

/** The lines `tactiql print <mutation>` prints after the document. */
export function afterMutationLines(field: string, rows: readonly AfterMutation[], others: number, cache: MutationCache = 'document'): string[] {
  if (!rows.length) return [];
  const lines = [`# after ${field}, with ${cache === 'graphcache' ? 'Graphcache' : "urql's document cache"} (mounted queries):`];
  for (const row of rows) {
    if (row.outcome === 'patched') {
      const unless = row.unlessMoved ? ` (asked again when the result sets ${row.unlessMoved.join(' or ')} to another object than it has, carrying less of it than the query reads)` : '';
      lines.push(`#   ${row.query}: updated from the result${unless}`);
      continue;
    }
    // One line per query: the reasons that always hold first, then each condition with its reasons.
    const groups = new Map<string, string[]>();
    for (const reason of mergeNamed(row.why)) {
      const rules = groups.get(reason.when ?? '') ?? [];
      if (!rules.includes(reason.rule)) rules.push(reason.rule);
      groups.set(reason.when ?? '', rules);
    }
    const parts = [...groups].sort(([a], [b]) => (a ? 1 : 0) - (b ? 1 : 0)).map(([when, rules]) => `${when ? `${when}: ` : ''}${rules.join(', ')}`);
    const feed = row.feed ? ` (${feedNote(row.feed).text})` : '';
    lines.push(`#   ${row.query}: asked again${parts[0]!.startsWith('when ') ? ' ' : ': '}${parts.join('; ')}${feed}`);
  }
  if (others) lines.push(`#   (${others} other quer${others === 1 ? 'y holds' : 'ies hold'} none of its types: never asked again)`);
  const narrowed = rows.filter((row) => row.narrow);
  if (narrowed.length) {
    lines.push(`# an interface or union in the result carries what other queries read only of the types the code narrows it to:`);
    for (const row of narrowed) lines.push(`#   ${row.query}: updated from the result where the code narrows what ${field} returns to ${row.narrow!.join(' or ')} (\`if (x.__typename === '${row.narrow![0]}')\`)`);
  }
  const notes = rows.filter((row) => row.onlyLinked);
  if (notes.length) {
    lines.push('# note, about a possible future rule where links in a result do not count as returned:');
    for (const row of notes) {
      const types = row.onlyLinked!;
      // The words of the run time's `cause.rule` for such a request.
      const holds = row.why.some((each) => each.when?.startsWith('when it holds'));
      lines.push(`#   ${row.query}: ${types.join(', ')} only named by the result${holds ? ' (where it holds none of the objects it reads)' : ''}`);
    }
  }
  return lines;
}

/** A field a mutation call's `patch` writes, and the queries that read it (for `tactiql print`). */
export interface PatchReach {
  /** `Todo.commentCount`; `Query.openCount` for the root's own values. */
  readonly field: string;
  readonly queries: readonly string[];
  /** The mutation's result carries the field on objects of the type it returns: where the patch names one, the result's value wins. */
  readonly carried: boolean;
}

/**
 * The queries that read each field `patch` writes: at run time those that show a patched
 * object (the root: every one of them) are asked again once the mutation succeeds, unless
 * the result carries the field. A field no query reads changes nothing on screen.
 */
export function patchReaches(
  schema: SchemaModel,
  writes: Readonly<Record<string, readonly string[]>>,
  entities: ResultEntities | undefined,
  queries: readonly { readonly name: string; readonly document: string }[],
): PatchReach[] {
  const wanted = new Set(Object.entries(writes).flatMap(([type, fields]) => fields.map((field) => `${type}.${field}`)));
  const readers = new Map<string, Set<string>>([...wanted].map((field) => [field, new Set<string>()]));
  for (const query of queries) {
    const info = new TypeInfo(schema.schema);
    visit(parse(query.document), visitWithTypeInfo(info, {
      Field(node) {
        const parent = info.getParentType();
        if (!parent) return;
        // A field read on an interface or union is read on each of its object types.
        const owners = isAbstractType(parent) ? schema.schema.getPossibleTypes(parent).map((type) => type.name) : [parent.name];
        for (const owner of owners) readers.get(`${owner}.${node.name.value}`)?.add(query.name);
      },
    }));
  }
  return [...wanted].map((field) => {
    const [type, name] = field.split('.') as [string, string];
    return { field, queries: [...readers.get(field)!].sort(), carried: !!entities?.[type]?.fields.includes(name) };
  });
}

/**
 * A list a mutation call inserts into, as `tactiql print` and the request log name it:
 * `Query.todos` (a root list, with `key` its response key: the arguments it is read with),
 * `Ticket.comments` (a list of an object), or `the feed` (`insert: { into: feed }`).
 */
export interface InsertTarget {
  readonly list: string;
  /** The type of its items. */
  readonly type: string;
  /** A root list's response key (`todos_63f06fd0`): the queries that select it hold the list. */
  readonly key?: string | undefined;
  /** `into: feed`: the pages operations of the feed, where the compiler follows it to its every `startPages()`. */
  readonly feeds?: readonly string[] | undefined;
  /**
   * Asked nothing again, in the request log's words: an insert with `refetch: false` whose
   * result has an object to take the row's place.
   */
  readonly quiet?: string | undefined;
  /** Quiet, but an end insert into a list its `first` bounds: asked when it shows all of it (the number, or true where it is no literal). */
  readonly full?: number | true | undefined;
  /** At the end of a `{ previous }` feed the compiler cannot tell the paging of: asked unless it pages by cursor. */
  readonly appends?: 'unknown' | undefined;
  /** Where the result can have no object to insert (`createThread.thread is not null`): the list is asked only when it has one (see `insertedAt`). */
  readonly when?: string | undefined;
  /** Asked again whatever `refetch` says: a page reads what the row changes and the client cannot write (`LabelConnection.totalCount`, TACTIQL1363). */
  readonly asks?: string | undefined;
  /**
   * `remove: { from: list }` of a list read from one query's data where the call names it
   * (`issue.labels(...)`, `issue` of `startQuery()` in the same module): that query shows the list
   * when the call runs, so it is asked, where another that can hold the list may be.
   */
  readonly heldBy?: string | undefined;
}

/** The request log's rule for an insert at the end of a `{ previous }` feed paged by cursor. */
export const appendedRule = 'appended at the end of a { previous } feed';
const unlessCursor = 'asked unless the feed pages by cursor (then the row is the newest and nothing is asked)';

/** The request log's rule for the row of a subscription's event (`insert` of a subscription). */
export const eventRule = (at: 'start' | 'end' | undefined) => `an event's row: it is at ${at === undefined ? 'insert.at' : `the ${at}`} until the list is next asked`;

/**
 * What each event of a subscription with `insert` or `remove` does to the lists on screen, as
 * `tactiql print` says it: the row goes in (or out) and nothing is asked.
 */
export function eventLines(field: string, call: { readonly insertsInto?: readonly InsertTarget[] | undefined; readonly removes?: readonly string[] | undefined; readonly removesFromFeed?: readonly string[] | undefined; readonly removesFromFeeds?: readonly string[] | undefined; readonly removesFromLists?: readonly InsertTarget[] | undefined; readonly unbrought?: readonly string[] | undefined }): string[] {
  const lines: string[] = [];
  for (const target of call.insertsInto ?? []) {
    const name = target.feeds?.length ? `the feed (${target.feeds.join(', ')})` : target.list;
    const at = target.quiet?.match(/at the (start|end)/)?.[1];
    lines.push(`# each ${field} event inserts into ${name}${at ? ` at its ${at}` : ''}: asked again: nothing (${target.quiet ?? eventRule(undefined)})`);
    if (target.full !== undefined) {
      lines.push(`#   where it shows ${target.full === true ? 'as many items as first asks for' : `the ${target.full} items first: ${target.full} asks for`}, the row is not shown: the server's list would not have it either`);
    }
  }
  if (call.removes?.length) lines.push(`# each ${field} event removes the ${call.removes.join(' or ')} it names from every list on screen: asked again: nothing`);
  if (call.removesFromFeed?.length) {
    const feeds = call.removesFromFeeds?.length ? ` (${call.removesFromFeeds.join(', ')})` : '';
    lines.push(`# each ${field} event removes the ${call.removesFromFeed.join(' or ')} it names from the feed${feeds}: asked again: nothing`);
  }
  for (const target of call.removesFromLists ?? []) lines.push(`# each ${field} event removes the ${target.type.replace(/ \| /g, ' or ')} it names from ${target.list}: asked again: nothing`);
  if (call.unbrought?.length) {
    // An event asks nothing again: a read it cannot carry shows the former value until something asks.
    // The object types `refetch` takes: the owner of a field, or the members of an interface or union.
    const types = [...new Set(call.unbrought.flatMap((each) => /members of \w+ \(([^)]+)\)/.exec(each)?.[1]?.split(', ') ?? [/^[_A-Za-z]\w*(?=\.)/.exec(each)?.[0] ?? []].flat()))];
    lines.push(`# a ${field} event cannot bring what queries read of: ${call.unbrought.join(', ')}; a screen that shows it keeps the former value ` +
      `where an event changes it (development warns where an event moves a link): refetch: [${types.map((type) => `'${type}'`).join(', ')}] asks the queries that hold one`);
  }
  return lines;
}

/** The request log's rule for a quiet insert with `refetch: false` (`Inserted.quiet` at run time). */
export const promisedRule = (at: 'start' | 'end' | undefined) => `you said refetch: false; the row is at ${at === undefined ? 'insert.at' : `the ${at}`} until the list is next asked`;

/** Whether the call's inserts ask again whatever `refetch` says: some list is not quiet, or is bounded. */
export function insertsAsk(call: PatchCall): boolean {
  if (!call.inserts) return false;
  const targets = call.insertsInto ?? [];
  return !targets.length || targets.some((target) => target.quiet === undefined || target.full !== undefined);
}

/**
 * The lists of a call's inserts (the compiler's checks of them), once each. `feedsOf` names the
 * pages operations a feed comes from, or nothing where the compiler cannot follow it to each.
 */
export function insertTargets<Check extends {
  readonly field: string;
  readonly type: string;
  readonly parents: readonly string[];
  readonly key?: string | undefined;
  readonly feed?: unknown;
  readonly place?: 'start' | 'end' | undefined;
  readonly previous?: true | undefined;
  readonly first?: number | true | undefined;
  readonly event?: unknown;
}>(
  checks: readonly Check[],
  root: string,
  feedsOf: (check: Check) => readonly string[] | undefined = () => undefined,
  /** `refetch: false`, and whether the result has an object of the type to take the row's place: undefined without `refetch: false`. */
  promised?: (check: Check) => boolean,
  /** An end insert into a `{ previous }` feed: whether that feed pages by cursor (asked nothing), undefined where the compiler cannot tell. */
  appendsTo?: (check: Check) => boolean | undefined,
  /** Where the result can have no object to insert, by type (see `insertedAt`): `when` on the target. */
  inserted: Readonly<Record<string, { readonly when?: string | undefined }>> = {},
  /** Why the list is asked again whatever `refetch` says (TACTIQL1363): a page reads what the row changes. */
  counted: (check: Check) => string | undefined = () => undefined,
): InsertTarget[] {
  const out = new Map<string, InsertTarget>();
  for (const check of checks) {
    const feeds = check.feed ? feedsOf(check) : undefined;
    const asks = check.event ? undefined : counted(check);
    // As the runtime decides (`Inserted.quiet`): refetch: false with an object in the result. (The end of a { previous }
    // feed is quiet too where it pages by cursor, which the run time knows by its parameter: print says asked.)
    // An event's row is the server's: it asks nothing, wherever it goes.
    const promise = !!check.event || (!asks && promised?.(check));
    const appends = check.event ? false : check.feed && check.previous && check.place === 'end' ? appendsTo?.(check) : false;
    const quiet = check.event ? { quiet: eventRule(check.place) } : promise ? { quiet: promisedRule(check.place) } : appends ? { quiet: appendedRule } : appends === undefined ? { appends: 'unknown' as const } : {};
    const full = promise && !check.feed && check.place !== 'start' && check.first !== undefined ? { full: check.first } : {};
    // A result that can have null in place of the object (a create the server refused) inserts nothing then, and asks nothing.
    const when = inserted[check.type]?.when;
    const target: InsertTarget = check.feed
      ? { list: 'the feed', type: check.type, ...(feeds ? { feeds: sorted(feeds) } : {}), ...quiet, ...(when ? { when } : {}) }
      : { list: `${check.parents.join(' | ')}.${check.field}`, type: check.type, ...(check.parents.length === 1 && check.parents[0] === root && check.key ? { key: check.key } : {}), ...quiet, ...full, ...(when ? { when } : {}), ...(asks ? { asks } : {}) };
    const id = `${target.list} ${target.key ?? ''} ${target.feeds?.join() ?? ''}`;
    // The same list twice: asked where either is.
    const before = out.get(id);
    out.set(id, before && (before.quiet === undefined || target.quiet === undefined) ? { ...target, quiet: undefined, full: undefined, appends: before.appends ?? target.appends } : target);
  }
  return [...out.values()].map((target) => Object.fromEntries(Object.entries(target).filter(([, value]) => value !== undefined)) as unknown as InsertTarget);
}

/**
 * The lists of a call's `remove: { from: list }` read from query data (the compiler's checks of
 * them), once each: the list, the types it takes out of it, and why it is asked again whatever
 * `refetch` says. A list a definition returns has no field: it is named as written.
 */
export function removeTargets<Check extends { readonly field: string; readonly into: string; readonly parents: readonly string[]; readonly key?: string | undefined; readonly removes?: readonly string[] | undefined }>(
  checks: readonly Check[],
  root: string,
  counted: (check: Check) => string | undefined = () => undefined,
  heldBy: (check: Check) => string | undefined = () => undefined,
): InsertTarget[] {
  const out = new Map<string, InsertTarget>();
  for (const check of checks) {
    const asks = counted(check);
    const held = heldBy(check);
    const target: InsertTarget = {
      list: check.field ? `${check.parents.join(' | ')}.${check.field}` : check.into,
      type: (check.removes ?? []).join(' | '),
      ...(check.parents.length === 1 && check.parents[0] === root && check.key ? { key: check.key } : {}),
      ...(asks ? { asks } : {}),
      ...(held !== undefined ? { heldBy: held } : {}),
    };
    const id = `${target.list} ${target.key ?? ''}`;
    // The same list removed from twice, from the data of two queries (or once of none): neither holds it surely.
    const before = out.get(id);
    if (before && before.heldBy !== target.heldBy) {
      const { heldBy: _, ...rest } = target;
      out.set(id, rest);
    } else out.set(id, target);
  }
  return [...out.values()];
}

/** The response keys a query's document selects at its root (`todos_63f06fd0`, `viewer`). */
const rootKeysOf = (() => {
  const known = new Map<string, ReadonlySet<string>>();
  return (document: string): ReadonlySet<string> => {
    let keys = known.get(document);
    if (!keys) {
      keys = new Set();
      try {
        for (const definition of parse(document).definitions) {
          if (definition.kind !== Kind.OPERATION_DEFINITION) continue;
          for (const selection of definition.selectionSet.selections) if (selection.kind === Kind.FIELD) (keys as Set<string>).add(selection.alias?.value ?? selection.name.value);
        }
      } catch { /* not a document: no keys */ }
      known.set(document, keys);
    }
    return keys;
  };
})();

/**
 * Whether a query can hold the list `list` of `type` (`Issue.labels`, `Issue | PullRequest.labels`
 * for a field of several types): read without arguments, with them, or as a connection's edges or nodes.
 */
const holdsList = (places: QueryPlaces | undefined, type: string, list: string) => {
  const place = places?.open.get(type);
  if (!place) return false;
  const dot = list.lastIndexOf('.');
  const each = list.includes(' | ') ? list.slice(0, dot).split(' | ').map((parent) => `${parent}${list.slice(dot)}`) : [list];
  return [list, ...each].some((one) => place.lists.has(one) || place.held.has(one));
};

/**
 * Why a query is asked again for a list the call inserts into, as the runtime asks it (`inserts
 * into Query.todos`): a root list where the query selects it with the same arguments; a list of
 * an object, or the feed, where the query can hold it (the data and the feed decide).
 */
export function insertReasons(targets: readonly InsertTarget[], query: { readonly name: string; readonly typenames: readonly string[]; readonly places?: QueryPlaces | undefined; readonly pagedBy?: readonly string[] | undefined; readonly document?: string | undefined }): { asked: 'yes' | 'may'; why: string }[] {
  const reasons: { asked: 'yes' | 'may'; why: string }[] = [];
  // A result that can have no object to insert (`createThread { thread: null, errors }`) inserts nothing and asks nothing.
  const push = (target: InsertTarget, asked: 'yes' | 'may', why: string, when?: string) => {
    const conditions = [when, target.when].filter(Boolean);
    reasons.push({ asked: conditions.length ? 'may' : asked, why: conditions.length ? `${why} (when ${conditions.join(' and ')})` : why });
  };
  for (const target of targets) {
    if (target.quiet !== undefined && target.full === undefined) continue;
    if (target.full !== undefined) {
      const bound = target.full === true ? 'as many items as first asks for' : `the ${target.full} items first: ${target.full} asks for`;
      const holds = target.key !== undefined ? !!query.document && rootKeysOf(query.document).has(target.key) : holdsList(query.places, target.type, target.list);
      if (holds) push(target, 'may', `inserts into ${target.list}`, `it shows ${bound}`);
      continue;
    }
    if (target.key !== undefined) {
      if (query.document && rootKeysOf(query.document).has(target.key)) push(target, 'yes', `inserts into ${target.list}`);
    } else if (target.list === 'the feed') {
      // A feed the compiler follows to its startPages(): that one, no other.
      if (target.appends) {
        if (target.feeds ? target.feeds.includes(query.name) : query.pagedBy && query.typenames.includes(target.type)) {
          const conditions = [target.feeds ? 'it pages by offset' : 'it is the feed the call inserts into, and pages by offset', target.when].filter(Boolean);
          reasons.push({ asked: 'may', why: `inserts into the feed (when ${conditions.join(' and ')}: by cursor the row is the newest and nothing is asked)` });
        }
      } else if (target.feeds) {
        if (target.feeds.includes(query.name)) push(target, 'yes', 'inserts into the feed');
      } else if (query.pagedBy && query.typenames.includes(target.type)) push(target, 'may', 'inserts into the feed', 'it is the feed the call inserts into');
    } else if (holdsList(query.places, target.type, target.list)) {
      const parent = target.list.slice(0, target.list.lastIndexOf('.'));
      push(target, 'may', `inserts into ${target.list}`, `it holds the ${parent.includes(' | ') ? 'object' : parent} the call inserts into`);
    }
  }
  return reasons;
}

/**
 * Why a query is asked again for a list the call's `remove: { from: list }` takes an object out
 * of: a root list where the query selects it, a list of an object where the query can hold it.
 * `counted`: only those asked whatever `refetch` says (TACTIQL1363), with that reason.
 */
export function removeReasons(targets: readonly InsertTarget[], query: { readonly name?: string | undefined; readonly typenames: readonly string[]; readonly places?: QueryPlaces | undefined; readonly document?: string | undefined }, counted = false): { asked: 'yes' | 'may'; why: string }[] {
  const reasons: { asked: 'yes' | 'may'; why: string }[] = [];
  for (const target of targets) {
    if (counted && !target.asks) continue;
    const parent = target.list.slice(0, target.list.lastIndexOf('.'));
    // A list of an object: where the query can hold that list.
    const holds = target.key !== undefined
      ? !!query.document && rootKeysOf(query.document).has(target.key)
      : target.type.split(' | ').some((type) => holdsList(query.places, type, target.list));
    if (!holds) continue;
    const why = `${target.type} removed from ${target.list}${counted ? `: ${target.asks}` : ''}`;
    // A root list the query selects, or the query whose data the call read the list from: it shows the list.
    const surely = target.key !== undefined || (target.heldBy !== undefined && target.heldBy === query.name);
    reasons.push(surely ? { asked: 'yes', why } : { asked: 'may', why: `${why} (when it holds the ${parent.includes(' | ') ? 'object' : parent} the call removes from)` });
  }
  return reasons;
}

/** What a mutation call says about what is asked again after it: its `refetch`, and whether it inserts into a list. */
export interface PatchCall {
  readonly refetch?: RefetchOption | undefined;
  readonly inserts?: boolean | undefined;
  /** The lists it inserts into: a query that holds one is asked again, whatever `refetch` says. */
  readonly insertsInto?: readonly InsertTarget[] | undefined;
  /** The types of the objects its `remove` takes out of lists: a query that holds one is asked again. */
  readonly removes?: readonly string[] | undefined;
  /** The types its `remove: { from: feed }` takes out of that feed only: the feed is asked again, no other query. */
  readonly removesFromFeed?: readonly string[] | undefined;
  /** The pages operations of those feeds, where the compiler follows each to its `startPages()`. */
  readonly removesFromFeeds?: readonly string[] | undefined;
  /** The lists read from query data its `remove: { from: list }` takes objects out of: a query that holds one is asked again. */
  readonly removesFromLists?: readonly InsertTarget[] | undefined;
}

/** Whether a query that shows a field of the patch is asked again once the mutation succeeds, and why. */
export interface PatchAsk {
  readonly query: string;
  readonly asked: 'yes' | 'no' | 'may';
  readonly why: string;
}

const typesText = (types: readonly string[]) => `[${types.map((type) => `'${type}'`).join(', ')}]`;

/**
 * Per query that reads a field the patch writes: whether the runtime asks it again once the
 * mutation succeeds. As the runtime decides: an insert in the call asks whatever `refetch`
 * says; `refetch: false` asks none; a list of types asks the queries that can hold one of
 * them; without `refetch` each is asked. Where the result carries the field, only the data
 * says (the patched object may be the one it returns); a `refetch` the compiler cannot read
 * is decided when the call runs.
 */
export function patchAsks(reach: PatchReach, call: PatchCall, typenamesOf: (query: string) => readonly string[]): PatchAsk[] {
  const refetch = call.refetch ?? { kind: 'none' as const };
  return reach.queries.map((query) => {
    let ask: PatchAsk;
    if (insertsAsk(call) && refetch.kind !== 'none') ask = { query, asked: 'yes', why: `patch writes ${reach.field}: the call inserts into a list, which asks again whatever refetch says` };
    else if (refetch.kind === 'false') ask = { query, asked: 'no', why: 'refetch: false' };
    else if (refetch.kind === 'types' && !refetch.types.length) ask = { query, asked: 'no', why: 'refetch: [] names no type' };
    else if (refetch.kind === 'types') {
      const held = typenamesOf(query).filter((type) => refetch.types.includes(type));
      ask = held.length
        ? { query, asked: 'yes', why: `refetch: ${typesText(refetch.types)} names ${held.join(', ')}` }
        : { query, asked: 'no', why: `it holds none of the types refetch: ${typesText(refetch.types)} names` };
    } else if (refetch.kind === 'unknown') {
      ask = { query, asked: 'may', why: `refetch is \`${refetch.text}\`, decided when the call runs: asked unless it is false or a list of types the query cannot hold` };
    } else ask = { query, asked: 'yes', why: `patch writes ${reach.field}` };
    if (ask.asked === 'yes' && reach.carried) {
      const [type, name] = reach.field.split('.');
      ask = {
        query,
        asked: 'may',
        why: `not when the patched ${type} is the one the result returns: the result carries ${name}, and its value shows; another ${type} is asked`,
      };
    }
    return ask;
  });
}

/** `tactiql print`'s lines for a mutation call's `patch`. */
export function patchLines(field: string, reaches: readonly PatchReach[], call: PatchCall = {}, typenamesOf: (query: string) => readonly string[] = () => []): string[] {
  if (!reaches.length) return [];
  const refetch = call.refetch ?? { kind: 'none' as const };
  const inserting = insertsAsk(call);
  const then = inserting && refetch.kind !== 'none'
    ? `refetch: ${refetchText(refetch)}, but the call inserts into a list, so on success the queries that show a field it writes are asked again`
    : refetch.kind === 'false' || (refetch.kind === 'types' && !refetch.types.length)
      ? `refetch: ${refetchText(refetch)}, so none is asked again: what it writes shows until a request sent after the mutation answers for each query (refetch(query), a poll, new variables)`
      : refetch.kind === 'types'
        ? `on success the queries that show a field it writes and can hold a type refetch: ${typesText(refetch.types)} names are asked again`
        : refetch.kind === 'unknown'
          ? `refetch is \`${refetch.text}\`, decided when the call runs: on success the queries that show a field it writes may be asked again`
          : 'on success the queries that show a field it writes are asked again';
  const lines = [`# patch of ${field}: shown while it runs, taken back if it fails; ${then}`];
  for (const reach of reaches) {
    if (!reach.queries.length) {
      lines.push(`#   ${reach.field}: read by no query, so it changes nothing on screen`);
      continue;
    }
    const asks = patchAsks(reach, call, typenamesOf);
    const said = (ask: PatchAsk) => ask.asked === 'yes' ? `asked again: ${ask.why}` : ask.asked === 'no' ? `not asked again: ${ask.why}` : `may be asked again: ${ask.why}`;
    // What the header says already goes without saying; otherwise each query says what happens to it.
    const plain = (ask: PatchAsk) => (ask.asked === 'yes' && (refetch.kind === 'none' || inserting)) ||
      (ask.asked === 'no' && !inserting && (refetch.kind === 'false' || (refetch.kind === 'types' && !refetch.types.length)));
    const first = asks[0]!;
    if (asks.every(plain)) lines.push(`#   ${reach.field}: read by ${reach.queries.join(', ')}`);
    else if (asks.every((ask) => ask.asked === first.asked && ask.why === first.why)) lines.push(`#   ${reach.field}: read by ${reach.queries.join(', ')} (${said(first)})`);
    else lines.push(`#   ${reach.field}: read by ${asks.map((ask) => (plain(ask) ? ask.query : `${ask.query} (${said(ask)})`)).join(', ')}`);
  }
  return lines;
}

/** What makes a cached result from before a mutation call older: a query that mounts later with one asks once. */
export interface LaterMount {
  /** Per type: the keyed objects the result returns, the objects `remove` takes out, the types `refetch` names. */
  readonly types: readonly string[];
  /** Per field: what `patch` writes beside the result (a query that holds the type but reads none of these keeps its cache). */
  readonly fields: readonly string[];
  /** The call inserts into a list: the queries that can hold what it inserts. */
  readonly inserts?: true;
  /** Of `types`, those the result names by key alone (`subject { id }` of an interface): `tactiql print` counts them when there are many. */
  readonly keyOnly?: readonly string[];
}

/**
 * What the run time marks older when the call succeeds (`patched` in optimistic.ts): a query
 * not mounted then, whose cached result is from before it, asks once on its next mount
 * (request log: `stale: patch`). The result's objects count per type: the result may change
 * what it does not carry, as the rule says of a query on screen. `patch` counts per field.
 */
export function laterMount(entities: ResultEntities | undefined, call: PatchCall, reaches: readonly PatchReach[]): LaterMount | undefined {
  // A call that says nothing beyond its result: urql's document cache lets go of what it would ask, as without tactiql.
  if (!reaches.length && !call.refetch && !call.removes?.length && !call.removesFromFeed?.length && !call.inserts) return undefined;
  const types = new Set(Object.entries(entities ?? {}).filter(([type, entity]) => countsAsReturned(type, entity)).map(([type]) => type));
  for (const type of [...(call.removes ?? []), ...(call.removesFromFeed ?? [])]) types.add(type);
  if (call.refetch?.kind === 'types') for (const type of call.refetch.types) types.add(type);
  const fields = reaches.filter((reach) => reach.queries.length && !types.has(reach.field.split('.')[0]!)).map((reach) => reach.field);
  const keyOnly = [...types].filter((type) => entities?.[type]?.fields.every((name) => entities[type]!.keys.includes(name)));
  return types.size || fields.length || call.inserts
    ? { types: sorted(types), fields: sorted(fields), ...(call.inserts ? { inserts: true as const } : {}), ...(keyOnly.length ? { keyOnly: sorted(keyOnly) } : {}) }
    : undefined;
}

/** More types than this that a result names by key alone are counted in `tactiql print`, not named. */
const NAMED_BY_KEY = 5;

/**
 * `tactiql print`'s line for `laterMount`. Types the result names by key alone are counted when
 * there are more than a few (`subject: Node` of GitHub's `addComment` names hundreds).
 */
export function laterMountLine(later: LaterMount | undefined): string[] {
  if (!later) return [];
  const counted = (later.keyOnly?.length ?? 0) > NAMED_BY_KEY ? new Set(later.keyOnly) : undefined;
  const named = counted ? later.types.filter((type) => !counted.has(type)) : later.types;
  const byKey = counted ? `any of ${counted.size} types the result names by key alone (tactiql print --json lists them)` : '';
  const what = [
    ...(later.types.length ? [`can hold ${[...named, ...(byKey ? [byKey] : [])].join(' or ')}`] : []),
    ...(later.fields.length ? [`reads ${later.fields.join(' or ')}`] : []),
    ...(later.inserts ? ['can hold what it inserts'] : []),
  ].join(', or ');
  // urql's document cache lets go of what it would ask; what a cache keeps is asked as older (request log: `stale: patch`).
  return [`# a query not mounted when it succeeds that ${what} asks once when it next mounts with a cached result from before it`];
}

/** Whether a query is asked again once a mutation call succeeds, and each reason. */
export interface MutationAsk {
  readonly query: string;
  readonly asked: 'yes' | 'no' | 'may';
  readonly why: readonly string[];
}

/**
 * Per query of the project: whether it is asked again once a mutation call succeeds, with
 * urql's document cache, from all the call says. Without `refetch`, the cache's rule
 * (`afterMutation`; a reason with a condition is "may"); with `false` or `[]` none; with a
 * list of types the queries that can hold one; one the compiler cannot read "may". An insert
 * asks again whatever `refetch` says; the patch asks the queries that show a field it writes
 * (`patchAsks`). "yes" where any reason asks, "may" where one might, else "no".
 * `rule`: the cache's rule as the project's cache has it, where the caller computed it (with
 * Graphcache, `afterMutationGraphcache`: a query the rule does not name is asked by none of it).
 */
/**
 * Whether a reason is an empty list or a null link (`list of Ticket`, asked where it shows none) of
 * a type the call removes (`remove`): an object the call removes belongs in no place, and the run
 * time's `nullPlace` does not ask it for one. Print and the snapshot leave such a reason out.
 */
export function placeOfRemoved(why: { readonly rule: string; readonly when?: string | undefined }, removes: readonly string[] | undefined): boolean {
  return /^when it (holds|shows) no /.test(why.when ?? '') && (removes ?? []).some((type) => why.rule === `list of ${type}` || why.rule.startsWith(`link to ${type} from `));
}

export function mutationAsks(
  call: PatchCall & {
    readonly entities?: ResultEntities | undefined;
    readonly typenames: readonly string[];
    readonly directResultTypes?: readonly string[] | undefined;
    readonly namedResultTypes?: readonly string[] | undefined;
    readonly abstractResultTypes?: readonly string[] | undefined;
  },
  queries: readonly { readonly name: string; readonly typenames: readonly string[]; readonly places?: QueryPlaces | undefined; readonly pagedBy?: readonly string[] | undefined; readonly document?: string | undefined }[],
  reaches: readonly PatchReach[] = [],
  rule?: { readonly cache: MutationCache; readonly rows: readonly AfterMutation[] },
): MutationAsk[] {
  const refetch = call.refetch ?? { kind: 'none' as const };
  const inserting = insertsAsk(call);
  // An insert asks its own list, not what the cache's rule would: `refetch` decides those.
  const rows = refetch.kind === 'none' || refetch.kind === 'unknown'
    ? rule?.rows ?? afterMutation(call.entities, call.typenames, queries, call.directResultTypes, call.namedResultTypes, call.abstractResultTypes)
    : [];
  const byType = rule?.cache !== 'graphcache';
  const typenamesOf = (name: string) => queries.find((query) => query.name === name)?.typenames ?? [];
  return queries.map((query) => {
    const reasons: { asked: 'yes' | 'may'; why: string }[] = [];
    const row = rows.find((each) => each.query === query.name);
    // What the cache's rule asks: every query of the result's types where the rule does not apply.
    // A feed asked for its list alone is left alone where its stableUnder names what the mutation changes: the data decides.
    // Definite where its call writes its stableUnder (none: asked as any list).
    const feed = row?.feed && !('pagedBy' in row.feed) ? feedNote(row.feed) : undefined;
    const kept = row?.why.filter((why) => !placeOfRemoved(why, call.removes));
    const ruled: { asked: 'yes' | 'may'; why: string }[] = row
      ? row.outcome === 'asked'
        ? kept!.map((why) => ({
            asked: why.when || feed?.may ? 'may' as const : 'yes' as const,
            why: why.when ? `${why.rule} (${why.when})` : feed ? `${why.rule} (${feed.text})` : why.rule,
          }))
        // In the request log's words (`Ticket.assignee changed`).
        : (row.unlessMoved ?? []).map((link) => ({ asked: 'may' as const, why: `${link} changed (when the result sets it to another object than it has, carrying less of it than the query reads)` }))
      : byType && !rows.length && query.typenames.some((type) => call.typenames.includes(type))
        ? [{ asked: 'yes' as const, why: `it can hold ${query.typenames.filter((type) => call.typenames.includes(type)).join(', ')}` }]
        : [];
    // `remove`: a query that holds the removed object is asked again, by the runtime's words.
    for (const type of call.removes ?? []) {
      if (query.typenames.includes(type)) ruled.push({ asked: 'may', why: `${type} removed (when it holds ${theObject(type)} the call removes)` });
    }
    // `remove: { from: feed }`: that feed alone.
    for (const type of call.removesFromFeed ?? []) {
      if (!query.pagedBy || !query.typenames.includes(type)) continue;
      // A feed the compiler follows: that one, where it holds the object (as a remove from every list).
      if (!call.removesFromFeeds) ruled.push({ asked: 'may', why: `${type} removed (when it is the feed the call removes from)` });
      else if (call.removesFromFeeds.includes(query.name)) ruled.push({ asked: 'may', why: `${type} removed (when it holds ${theObject(type)} the call removes)` });
    }
    if (refetch.kind === 'none') reasons.push(...ruled);
    // `remove: { from: list }`: the query that holds that list; whatever `refetch` says where a page reads its count (TACTIQL1363).
    reasons.push(...removeReasons(call.removesFromLists ?? [], query, refetch.kind !== 'none'));
    // What the patch asks of this query: with a list of types in `refetch`, that list says it alone.
    const patched = refetch.kind === 'types' && !inserting ? [] : reaches.flatMap((reach) => patchAsks(reach, call, typenamesOf)).filter((ask) => ask.query === query.name && ask.asked !== 'no');
    if (refetch.kind === 'unknown') {
      reasons.push(...ruled.map((reason) => ({ asked: 'may' as const, why: `${reason.why}, unless refetch (\`${refetch.text}\`) says otherwise` })));
      // A list of types asks every query that can hold one of them, whatever the result: beside the rule's own reasons (a null place).
      if (!patched.length && query.typenames.length) {
        reasons.push({ asked: 'may', why: `refetch is \`${refetch.text}\`, decided when the call runs: a list of types asks the queries that can hold one (this one holds ${query.typenames.join(', ')})` });
      }
    } else if (refetch.kind === 'types') {
      const held = query.typenames.filter((type) => refetch.types.includes(type));
      if (held.length) reasons.push({ asked: 'yes', why: `refetch: ${typesText(refetch.types)} names ${held.join(', ')}` });
    }
    for (const ask of patched) reasons.push({ asked: ask.asked as 'yes' | 'may', why: ask.why });
    // The lists the call inserts into: asked whatever `refetch` says, unless the insert is quiet.
    reasons.push(...insertReasons(call.insertsInto ?? [], query));
    const asked = reasons.some((reason) => reason.asked === 'yes') ? 'yes' : reasons.length ? 'may' : 'no';
    return { query: query.name, asked, why: [...new Set(reasons.filter((reason) => asked !== 'yes' || reason.asked === 'yes').map((reason) => reason.why))] };
  });
}

/** A query that keeps an older value after a mutation, and the fields: the result does not have them and nothing asks (see `keptAfter`). */
export interface KeptAfter {
  readonly query: string;
  readonly fields: readonly string[];
}

/**
 * After a call that says itself what is asked again (`refetch: false`, a list of types): the
 * queries it leaves alone that show a field of an object it returns which its result does not
 * have, and its `patch` does not write. If the mutation changed that field on the server, such
 * a query shows the old value until it is next asked. The compiler cannot know what a mutation
 * changes; it names the fields, and the code reads (or writes optimistically) the ones that do.
 */
export function keptAfter(
  operation: PatchCall & {
    readonly entities?: ResultEntities | undefined;
    readonly typenames: readonly string[];
    readonly directResultTypes?: readonly string[] | undefined;
    readonly patch?: Readonly<Record<string, readonly string[]>> | undefined;
  },
  asks: readonly MutationAsk[],
  selections: (query: string, type: string) => readonly string[] | undefined,
): KeptAfter[] {
  const kind = operation.refetch?.kind ?? 'none';
  if (kind !== 'false' && kind !== 'types') return [];
  // An object the result only names (`author { id }`) is a link: the call returned another object, not a changed one.
  const returned = Object.entries(operation.entities ?? {}).filter(([type, entity]) => operation.typenames.includes(type) && entity.keys.length &&
    (!operation.directResultTypes?.length || operation.directResultTypes.includes(type) || entity.fields.some((name) => !entity.keys.includes(name))));
  return asks.flatMap(({ query, asked }) => {
    if (asked === 'yes') return [];
    const fields = returned.flatMap(([type, entity]) => (selections(query, type) ?? [])
      .filter((entry) => (unpatched(entry) || !entity.fields.includes(entry)) && !operation.patch?.[type]?.includes(fieldOfEntry(entry)))
      .map((entry) => `${type}.${entry}`));
    return fields.length ? [{ query, fields }] : [];
  });
}

/** `tactiql print`'s lines for `keptAfter`. */
export function keptLines(kept: readonly KeptAfter[]): string[] {
  if (!kept.length) return [];
  return ['# not in the result, so if the mutation changes them these queries show the old value until they are next asked (read the field from the result, or name it in optimistic):',
    ...kept.map(({ query, fields }) => `#   ${query}: ${fields.join(', ')}`)];
}

const refetchText = (refetch: RefetchOption) =>
  refetch.kind === 'false' ? 'false' : refetch.kind === 'types' ? typesText(refetch.types) : refetch.kind === 'unknown' ? `\`${refetch.text}\`` : 'none';

/**
 * `tactiql print`'s lines for what is asked again after a mutation call that gives `refetch`,
 * in place of the cache's rule (`afterMutationLines`), which applies only without it: `false`
 * asks nothing (an insert's list still is), a list of types the queries that can hold one of
 * them, and one the compiler cannot read is decided when the call runs.
 */
export function refetchLines(
  field: string,
  call: PatchCall,
  queries: readonly { readonly name: string; readonly typenames: readonly string[] }[],
  rows: readonly AfterMutation[],
): string[] | undefined {
  const refetch = call.refetch;
  if (!refetch || refetch.kind === 'none') return undefined;
  const inserting = insertsAsk(call);
  const none = refetch.kind === 'types' && !refetch.types.length;
  if ((refetch.kind === 'false' || none) && call.insertsInto?.length) {
    // Each list it inserts into: left alone where the insert is quiet (`Inserted.quiet`), else asked to confirm the row.
    const lines = [refetch.kind === 'false'
      ? `# after ${field}: refetch: false, so no query is asked again${inserting ? ' but where the list the call inserts into is asked' : ''}:`
      : `# after ${field}: refetch: [], so ${inserting ? 'the inserted list is asked to confirm the row; nothing else' : 'no query is asked again'}:`];
    for (const target of call.insertsInto) {
      const name = target.list;
      // A result that can have null in place of the object asks nothing then (a create the server refused).
      const when = target.when ? ` when ${target.when}` : '';
      if (target.appends) lines.push(`#   ${name}: ${unlessCursor}${target.when ? `; only ${when.trim()}` : ''}`);
      else if (target.asks) lines.push(`#   ${name}: asked again${when}: ${target.asks} (TACTIQL1363)`);
      else if (target.quiet === undefined) {
        lines.push(refetch.kind === 'false'
          ? `#   ${name}: asked again: the result has no ${target.type} to take the row's place (TACTIQL1360)`
          : `#   ${name}: asked again to confirm the row${when} (refetch: false would leave it at insert.at)`);
      } else if (target.full === undefined) lines.push(`#   ${name}: not asked again: ${target.quiet}`);
      else lines.push(`#   ${name}: asked when it shows ${target.full === true ? 'as many items as first asks for' : `the ${target.full} items first: ${target.full} asks for`}${target.when ? ` and ${target.when}` : ''} (the row at the end would not be in its answer), else not asked again: ${target.quiet}`);
    }
    return lines;
  }
  const counted = (call.removesFromLists ?? []).filter((target) => target.asks);
  if ((refetch.kind === 'false' || none) && counted.length) {
    // A list the call removes from whose count a page reads: asked whatever refetch says.
    return [`# after ${field}: refetch: ${refetchText(refetch)}, so no query is asked again but where the list the call removes from is asked:`,
      ...counted.map((target) => `#   ${target.list}: asked again: ${target.asks} (TACTIQL1363)`)];
  }
  if (refetch.kind === 'false' || (refetch.kind === 'types' && !refetch.types.length)) {
    return [`# after ${field}: refetch: ${refetchText(refetch)}, so no query is asked again${inserting ? ' but the list the call inserts into' : ''}`];
  }
  if (refetch.kind === 'types') {
    const asked = queries.filter((query) => query.typenames.some((type) => refetch.types.includes(type)));
    const lines = [`# after ${field}: refetch: ${typesText(refetch.types)}, so the queries that can hold one of them are asked again${inserting ? ', and the list the call inserts into' : ''}:`];
    // In the request log's words (`cause.rule`).
    for (const query of asked) lines.push(`#   ${query.name}: refetch: ${typesText(refetch.types)} names ${query.typenames.filter((type) => refetch.types.includes(type)).join(', ')}`);
    const others = queries.length - asked.length;
    if (others) lines.push(`#   (${others} other ${others === 1 ? 'query holds' : 'queries hold'} none of them: not asked again)`);
    return lines;
  }
  const asked = rows.filter((row) => row.outcome === 'asked');
  const lines = [`# after ${field}: refetch is \`${refetch.text}\`, decided when the call runs: false asks no query again, a list of types the queries that can hold one of them` +
    (asked.length ? ", and undefined what urql's document cache asks again:" : '')];
  for (const row of asked) lines.push(`#   ${row.query}: may be asked again`);
  return lines;
}
