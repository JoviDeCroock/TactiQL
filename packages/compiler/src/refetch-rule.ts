/**
 * What is asked again after a mutation, with urql's document cache: the two lists a query's
 * artifact carries for it (`open`, `reads`), and the compiler's version of the run-time rule,
 * by type, for `nogql print <mutation>`.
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
 * `open` lists the keyed types with an open place (`[Ticket]` for a list, `Ticket` for a link
 * only, `Ticket ticket(status:)` for a root field with other arguments than the key). `reads` lists, per keyed type held anchored, what the query reads there: a field the
 * patch can write (`subject`, `assignee`), or one it never writes, with a mark: arguments
 * (`timeline(first:)`), a list of objects (`watchers[]`), an object without key fields
 * (`address{}`). Key fields and `__typename` are left out: a result's object always has them.
 *
 * Read from the document, so it costs no type checker work.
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
import type { SchemaModel } from './schema.ts';

/** Where a query can hold each keyed type, for the rule and for `nogql print`. */
/**
 * A keyed type's open places in a query: in a list; linked from places that are not
 * anchored (`from`, the types that link to it); root fields that take its key and other
 * arguments (`filtered`: `ticket(status:)`), which can stop matching it.
 */
export interface OpenPlace {
  list: boolean;
  readonly from: Set<string>;
  readonly filtered: Set<string>;
}

export interface QueryPlaces {
  /** Keyed types with an open place (see `OpenPlace`). */
  readonly open: ReadonlyMap<string, Readonly<OpenPlace>>;
  /** Keyed types held anchored: what the query reads there (see the module comment). */
  readonly reads: ReadonlyMap<string, ReadonlySet<string>>;
  /** Per keyed type held anchored: its fields read there that link to keyed types, with those types (for `nogql print`). */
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
  const { operation, collect } = selectionsOf(schema, document);
  if (operation?.operation !== 'mutation' || !schema.mutationType) return [];
  const types = new Set<string>();
  const visit = (owner: string, sets: readonly (SelectionSetNode | undefined)[]) => {
    for (const nodes of collect(sets, owner).values()) {
      const field = schema.field(owner, nodes[0]!.name.value);
      if (!field) continue;
      for (const type of schema.possibleTypes(getNamedType(field.type).name)) {
        if (entities[type]?.keys.length) types.add(type);
        else visit(type, nodes.map((node) => node.selectionSet));
      }
    }
  };
  visit(schema.mutationType, [operation.selectionSet]);
  return sorted(types);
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

  /** `listed`: an object without key fields in a list (a connection's edge): the keyed objects it links to are items of the list. */
  const walk = (type: string, sets: readonly (SelectionSetNode | undefined)[], anchored: boolean, depth: number, listed = false) => {
    // A selection is finite; a depth this large is a document nobody writes.
    if (depth > 64) return;
    const object = schema.type(type);
    if (!object || !isObjectType(object)) return;
    const atRoot = depth === 0;
    const own = anchored && keyed(type) ? reads.get(type) ?? new Set<string>() : undefined;
    if (own && !reads.has(type)) reads.set(type, own);
    for (const [, nodes] of collect(sets, type)) {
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
          walk(child, childSets, false, depth + 1, list || (listed && !keyed(type)));
          continue;
        }
        const root = atRoot ? rootPlace(definition, nodes, child) : undefined;
        const childAnchored = root ? root.anchored : !!own && !list && !args.length;
        if (!childAnchored) {
          let place = open.get(child);
          if (!place) open.set(child, (place = { list: false, from: new Set(), filtered: new Set() }));
          if (list || (listed && !keyed(type))) place.list = true;
          else if (root?.filtered) place.filtered.add(root.filtered);
          else place.from.add(type);
        }
        walk(child, childSets, childAnchored, depth + 1);
      }
    }
  };
  walk(root.name, [operation.selectionSet], false, 0);
  return { open, reads, links };
}

/** The lists as an artifact carries them. */
export function compactPlaces(places: QueryPlaces): CompactPlaces {
  const out: CompactPlaces = {};
  const open = sorted(places.open.keys()).flatMap((type) => {
    const place = places.open.get(type)!;
    if (place.list) return [`[${type}]`];
    return [...(place.from.size ? [type] : []), ...sorted(place.filtered).map((field) => `${type} ${field}`)];
  });
  if (open.length) out.open = open;
  const reads = sorted(places.reads.keys()).filter((type) => places.reads.get(type)!.size);
  if (reads.length) out.reads = Object.fromEntries(reads.map((type) => [type, sorted(places.reads.get(type)!)]));
  return out;
}

/** What `nogql print <mutation>` says of one query. */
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
   * Patched: links of the objects it holds that the result can move to an object it carries
   * only the key of (`Ticket.assignee`, when the result selects `assignee { id }`): the run
   * time asks again when it does.
   */
  readonly unlessMoved?: readonly string[];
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

/**
 * The rule by type, for each query that can hold a type of the mutation's result (urql's
 * document cache asks no other query again): what the run time decides when the query holds
 * the result's objects. A query that holds none of them where it reads them (a ticket query
 * mounted on another id) is not asked again at run time either.
 */
export function afterMutation(
  entities: ResultEntities | undefined,
  typenames: readonly string[],
  queries: readonly { readonly name: string; readonly typenames: readonly string[]; readonly places?: QueryPlaces | undefined }[],
  directResultTypes: readonly string[] = [],
): AfterMutation[] {
  const onlyLinked = (type: string, entity: ResultEntities[string]): boolean =>
    !directResultTypes.includes(type) && entity.fields.every((name) => entity.keys.includes(name));
  const returned = Object.entries(entities ?? {}).filter(([type, entity]) => entity.keys.length && countsAsReturned(type, entity));
  // Without a keyed object the rule does not apply: every query of its types is asked again, as before.
  if (!returned.length) return [];
  // The patch writes nothing of an object without key fields: a query that can hold its type is asked again.
  const unkeyed = typenames.filter((type) => !entities?.[type]?.keys.length);
  const out: AfterMutation[] = [];
  for (const query of queries) {
    if (![...returned.map(([type]) => type), ...unkeyed].some((type) => query.typenames.includes(type))) continue;
    const why: { rule: string; when?: string; type: string }[] = [];
    const places = query.places;
    for (const type of unkeyed) if (query.typenames.includes(type)) why.push({ rule: `${type} has no key fields`, type });
    for (const [type, entity] of returned) {
      if (!query.typenames.includes(type)) continue;
      const open = places?.open.get(type);
      if (!places) {
        why.push({ rule: `returns ${type}`, type });
        continue;
      }
      if (open?.list) why.push({ rule: `list of ${type}`, type });
      else if (open) {
        if (open.from.size) why.push({ rule: `link to ${type} from ${sorted(open.from).join(', ')}`, type });
        for (const field of sorted(open.filtered)) why.push({ rule: `${field} may stop matching`, type });
      }
      if (open) continue;
      const read = places.reads.get(type);
      // A nested key-only link identifies its target. A directly returned object can have changed.
      if (!read || onlyLinked(type, entity)) continue;
      const when = `when it holds ${theObject(type)}`;
      for (const entry of sorted(read)) {
        if (unpatched(entry) || !entity.fields.includes(fieldOfEntry(entry))) why.push({ rule: `reads ${type}.${entry}`, when, type });
      }
    }
    if (!why.length) {
      // A link the result moves to an object it has only the key of shows nothing of that object.
      const moved = places ? returned.flatMap(([type, entity]) => onlyLinked(type, entity) ? [] : [...(places.links.get(type) ?? [])]
        .filter(([field, targets]) => entity.fields.includes(field) && targets.some((target) => {
          const read = places.reads.get(target);
          return !!read?.size && (!entities?.[target] || [...read].some((entry) => unpatched(entry) || !entities[target]!.fields.includes(fieldOfEntry(entry))));
        }))
        .map(([field]) => `${type}.${field}`)) : [];
      out.push({ query: query.name, outcome: 'patched', why, ...(moved.length ? { unlessMoved: sorted(new Set(moved)) } : {}) });
      continue;
    }
    const linked = [...new Set(why.map((each) => each.type))];
    const onlyLinks = linked.every((type) => !!entities?.[type] && onlyLinked(type, entities[type]));
    out.push({ query: query.name, outcome: 'asked', why, ...(onlyLinks ? { onlyLinked: linked } : {}) });
  }
  return out;
}

/** The lines `nogql print <mutation>` prints after the document. */
export function afterMutationLines(field: string, rows: readonly AfterMutation[], others: number): string[] {
  if (!rows.length) return [];
  const lines = [`# after ${field}, with urql's document cache (mounted queries):`];
  for (const row of rows) {
    if (row.outcome === 'patched') {
      const unless = row.unlessMoved ? ` (asked again when the result moves ${row.unlessMoved.join(' or ')} to an object it has only the key of)` : '';
      lines.push(`#   ${row.query}: patched${unless}`);
      continue;
    }
    // One line per query: the reasons that always hold first, then each condition with its reasons.
    const groups = new Map<string, string[]>();
    for (const reason of row.why) {
      const rules = groups.get(reason.when ?? '') ?? [];
      if (!rules.includes(reason.rule)) rules.push(reason.rule);
      groups.set(reason.when ?? '', rules);
    }
    const parts = [...groups].sort(([a], [b]) => (a ? 1 : 0) - (b ? 1 : 0)).map(([when, rules]) => `${when ? `${when}: ` : ''}${rules.join(', ')}`);
    lines.push(`#   ${row.query}: asked again${parts[0]!.startsWith('when ') ? ' ' : ': '}${parts.join('; ')}`);
  }
  if (others) lines.push(`#   (${others} other quer${others === 1 ? 'y holds' : 'ies hold'} none of its types: never asked again)`);
  const notes = rows.filter((row) => row.onlyLinked);
  if (notes.length) {
    lines.push('# note, about a possible future rule where links in a result do not count as returned:');
    for (const row of notes) {
      const types = row.onlyLinked!;
      lines.push(`#   ${row.query}: ${types.join(', ')} ${types.length === 1 ? 'is' : 'are'} only linked from the result`);
    }
  }
  return lines;
}
