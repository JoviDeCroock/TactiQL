/**
 * Where a query holds each keyed type (its anchored and open places, the `open` and `reads` lists of its artifact: see
 * `refetch-rule.ts`), and what a mutation's result returns and carries, read from the documents and the schema.
 */
import {
  getNamedType,
  getNullableType,
  isAbstractType,
  isListType,
  isNonNullType,
  isObjectType,
  Kind,
  parse,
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

export const sorted = (values: Iterable<string>): string[] => [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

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
export const carriedWhole = (entity: ResultEntities[string], type: string, entry: string, whole: ReadonlySet<string>): boolean => {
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

/** The keyed objects a mutation's result can hold, as its artifact lists them. */
export type ResultEntities = Readonly<Record<string, { readonly keys: readonly string[]; readonly fields: readonly string[] }>>;

/**
 * Whether a keyed object of a result counts as returned: every one does in this version,
 * nested ones too (`setStatus { assignee { id } }` returns a Member). The one predicate to
 * change if links stop counting; the run time has the same (`countsAsReturned`).
 */
export const countsAsReturned = (_type: string, _entity: ResultEntities[string]): boolean => true;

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
  // The same field nodes under the same type select the same: once. By node, not by name: a list
  // read with two argument sets, or a name found under two owners, is each time another selection.
  const seen = new Set<string>();
  const ids = new Map<SelectionSetNode, number>();
  const idOf = (set: SelectionSetNode) => {
    let id = ids.get(set);
    if (id === undefined) ids.set(set, (id = ids.size));
    return id;
  };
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
            // A link to a union or an interface, by the objects it can hold, as `queryPlaces` has it.
            : composite && !schema.possibleTypes(named).every((each) => keyFieldsOf(each).length) ? `${name}{}`
              : name);
      }
      if (!composite) continue;
      const children = nodes.map((node) => node.selectionSet);
      const selection = children.flatMap((set) => (set ? [idOf(set)] : [])).join();
      for (const each of schema.possibleTypes(named)) {
        const at = `${each}:${selection}`;
        if (seen.has(at)) continue;
        seen.add(at);
        walk(each, children, depth + 1);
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
export const named = (type: string) => `${/^[AEIO]/.test(type) ? 'an' : 'a'} ${type}`;
