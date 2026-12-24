/** The field lines of an operation's section in the snapshot: its document with the fragments flattened, and the notes of each field. */
import { type DocumentNode, type FieldNode as GraphQLFieldNode, type FragmentDefinitionNode, getNullableType, isListType, Kind, type OperationDefinitionNode, parse, type SelectionSetNode } from 'graphql';
import type { LinkedOperation } from '../../compiler/compiler-types.ts';
import type { Compiler } from '../../compiler/compiler.ts';
import { printInline } from '../../shared/print.ts';
import type { FieldBecause, FieldRow } from '../fields.ts';
import { listLabel, listLimit, type ListStep } from '../list-bounds.ts';
import { compare, DEPRECATED_NOTE, FIRST_PART_NOTE, LATER_NOTE, PICKED, type SnapshotField } from './format.ts';
import { listed, type Site } from './places.ts';

interface Node {
  /** Identity among its siblings: `name(args)`, or `... on Type`. */
  key: string;
  name: string;
  alias?: string;
  args: string;
  directives: Set<string>;
  on: string;
  /** The response key path, for the field rows. */
  path: string;
  list: boolean;
  /** What its limit arguments say (list-bounds.ts): of the list it is, or of the list without arguments it holds (`edges`). */
  limit: Pick<ListStep, 'limit' | 'variable' | 'by'>;
  inline?: string;
  children: Node[];
}

const REASONS: Partial<Record<FieldBecause['kind'], (entry: FieldBecause) => string>> = {
  key: () => 'key',
  cache: () => 'for the cache',
  otherQueries: () => 'for other queries',
  feed: (entry) => `first page of ${(entry as { feed: string }).feed}`,
  entity: (entry) => `how ${(entry as { feed: string }).feed} finds its entity`,
  // A field an inserted value writes, selected on the object that takes its place (`selected for the inserted value`).
  optimistic: (entry) => ((entry as { list?: string }).list === 'the inserted value' ? 'in an inserted value' : 'in an optimistic value'),
};

function deprecatedNote(schema: Compiler['schema'], on: string, name: string): string | undefined {
  if (schema.field(on, name)?.deprecationReason != null) return DEPRECATED_NOTE;
  if (!schema.isAbstract(on)) return undefined;
  const types = schema.possibleTypes(on).filter((type) => schema.field(type, name)?.deprecationReason != null);
  return types.length ? `${DEPRECATED_NOTE} on ${[...types].sort(compare).join(', ')}` : undefined;
}

/** What a list of objects' limit argument says: `up to 50`, `up to $limit`, or `unbounded` (list-bounds.ts). */
export const boundNote = (limit: Pick<ListStep, 'limit' | 'variable' | 'by'>): string =>
  limit.by === 'argument' ? `up to ${limit.limit}` : limit.by === 'variable' ? `up to $${limit.variable}` : 'unbounded';

/** The fields of an operation's document, fragments flattened, in a stable order, with their notes. */
export function fieldsOf(
  compiler: Compiler,
  operation: LinkedOperation,
  rowOf: (path: string, on: string, field: string) => FieldRow | undefined,
  context: {
    spreads: Map<string, Site & { path: string }>;
    sites: (row: FieldRow) => Site[];
    guards: (row: FieldRow) => Site[];
    shared: (on: string, field: string) => Site[];
  },
): SnapshotField[] {
  const { schema } = compiler;
  const document: DocumentNode = parse(operation.document);
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of document.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
  const definition = document.definitions.find((each): each is OperationDefinitionNode => each.kind === Kind.OPERATION_DEFINITION)!;
  const rootType = { query: schema.queryType, mutation: schema.mutationType, subscription: schema.subscriptionType }[operation.kind] ?? operation.kind;

  const merge = (into: Node[], set: SelectionSetNode, on: string, path: string, spreads: readonly string[]) => {
    for (const selection of set.selections) {
      if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = fragments.get(selection.name.value);
        if (!fragment || spreads.includes(fragment.name.value)) continue;
        const type = fragment.typeCondition.name.value;
        if (type === on) merge(into, fragment.selectionSet, on, path, [...spreads, fragment.name.value]);
        else merge(inlineOf(into, type, on, path).children, fragment.selectionSet, type, path, [...spreads, fragment.name.value]);
        continue;
      }
      if (selection.kind === Kind.INLINE_FRAGMENT) {
        const type = selection.typeCondition?.name.value ?? on;
        if (type === on) merge(into, selection.selectionSet, on, path, spreads);
        else merge(inlineOf(into, type, on, path).children, selection.selectionSet, type, path, spreads);
        continue;
      }
      const field = selection as GraphQLFieldNode;
      if (field.name.value === '__typename') continue;
      const args = field.arguments?.length ? `(${field.arguments.map(printInline).join(', ')})` : '';
      const key = `${field.name.value}${args}`;
      const responseKey = field.alias?.value ?? field.name.value;
      const at = path ? `${path}.${responseKey}` : responseKey;
      let node = into.find((each) => !each.inline && each.key === key);
      const type = schema.field(on, field.name.value)?.type;
      if (!node) {
        node = {
          key, name: field.name.value, args, directives: new Set(), on, path: at,
          list: !!type && isListType(getNullableType(type)), limit: listLimit(schema, on, field), children: [],
          ...(field.alias ? { alias: field.alias.value } : {}),
        };
        into.push(node);
      }
      node.directives.add((field.directives ?? []).map(printInline).join(' '));
      if (field.selectionSet) merge(node.children, field.selectionSet, namedType(type) ?? on, at, spreads);
    }
  };
  const inlineOf = (into: Node[], type: string, on: string, path: string): Node => {
    let node = into.find((each) => each.inline === type);
    if (!node) {
      node = { key: `... on ${type}`, name: '', args: '', directives: new Set(['']), on, path, list: false, limit: { by: 'unbounded' }, inline: type, children: [] };
      into.push(node);
    }
    return node;
  };
  const top: Node[] = [];
  merge(top, definition.selectionSet, rootType, '', []);

  const out: SnapshotField[] = [];
  /** `part`: the part of the response the parent arrives with (`<Later>`), said once where a part starts. */
  const emit = (nodes: Node[], depth: number, lists: readonly { label: string; path: string; limit?: number | undefined }[], parent?: Node, part?: string) => {
    const sorted = [...nodes].sort((a, b) => (a.inline ? 1 : 0) - (b.inline ? 1 : 0) || compare(a.key, b.key));
    const names = new Map<string, number>();
    for (const node of sorted) if (!node.inline) names.set(node.name, (names.get(node.name) ?? 0) + 1);
    for (const node of sorted) {
      if (node.inline) {
        out.push({ text: node.key, depth, open: true, notes: [] });
        emit(node.children, depth + 1, lists, parent, part);
        continue;
      }
      const row = rowOf(node.path, node.on, node.name);
      // Printed as written when every place selects it the same way; otherwise when it is fetched.
      const directive = node.directives.size === 1 ? [...node.directives][0]! : '';
      const alias = node.alias && (names.get(node.name) ?? 0) > 1 ? `${node.alias}: ` : '';
      const text = `${alias}${node.name}${node.args}${directive ? ` ${directive}` : ''}`;
      // A list without arguments in an object with them (a connection's `edges`): the page size is the object's.
      const { label, limitedBy } = listLabel(node, parent);
      const notes: string[] = [];
      // The schema deprecates it (the reason is in the schema, and in TACTIQL1372 at each read).
      const deprecated = deprecatedNote(schema, node.on, node.name);
      if (deprecated) notes.push(deprecated);
      if (node.list) notes.push('list');
      // A list of objects: up to how many items its limit argument asks (by name, see list-bounds.ts), the variable
      // that sets it, or that it has none. A list of scalars is left bare: nothing is fetched per item of it.
      if (node.list && node.children.length) notes.push(boundNote(limitedBy.limit));
      if (lists.length) {
        notes.push(`per item of ${lists.map((list) => list.label).join(' › ')}`);
        // For how many objects at most, when every list above it, and its own, has a number and there are two or more
        // (one is in its label already).
        const factors = [...lists.map((list) => list.limit), ...(node.list && node.children.length ? [limitedBy.limit.limit] : [])];
        if (factors.length > 1 && factors.every((factor) => factor !== undefined)) notes.push(`at most ${factors.reduce((product, factor) => product! * factor!, 1)}`);
      }
      if (row?.when && !directive) notes.push(`when ${row.when}`);
      // Selected in two parts: it arrives with whichever comes first.
      const own = row ? row.parts?.join(' or ') : part;
      if (own !== part) notes.push(own ? `${LATER_NOTE}${own}` : FIRST_PART_NOTE);
      for (const entry of row?.because ?? []) {
        const reason = REASONS[entry.kind]?.(entry);
        if (reason && !notes.includes(reason)) notes.push(reason);
      }
      // Each part by place (the file) and by line (the diff).
      const parts: { place: string; line: string }[] = [];
      const sites = row ? context.sites(row) : [];
      if (sites.length) {
        const read = listed(sites, 4);
        parts.push({ place: `read at ${read.place}`, line: `read at ${read.line}` });
      }
      // Under a list: where the data was first handed on inside the list's items, which says
      // whether every item is read or one picked out of them (`todos.find(...)`).
      // The innermost list that has one, so a field of a nested list says where its outer item came from.
      if (lists.length && row) {
        // Each read's: the first spread of its way in (`via`, outermost first) inside the list. Of
        // two reads', the shallower; of two as deep, the one handing on every item (it is why every
        // item has the field), then by place: not the order the reads were found in.
        const picked = (site: Site) => PICKED.test(site.place.replace(/`$/, '').replace(/^[^`]*`/, ''));
        const better = (a: Site & { path: string }, b: Site & { path: string }) =>
          a.path.length - b.path.length || Number(picked(a)) - Number(picked(b)) || compare(a.place, b.place);
        let best: (Site & { path: string }) | undefined;
        for (const { path: list } of [...lists].reverse()) {
          for (const entry of row.because) {
            if (entry.kind !== 'read' && entry.kind !== 'structural') continue;
            let first: (Site & { path: string }) | undefined;
            for (const name of entry.via) {
              const spread = context.spreads.get(name);
              if (spread && (spread.path === list || spread.path.startsWith(`${list}.`)) && (!first || spread.path.length < first.path.length)) first = spread;
            }
            if (first && (!best || better(first, best) < 0)) best = first;
          }
          if (best) break;
        }
        if (best) parts.push({ place: `from ${best.place}`, line: `from ${best.line}` });
      }
      // A guard the query cannot keep: why every row pays for it (the TACTIQL1342 note, in its words).
      if (row) for (const guard of context.guards(row)) parts.push({ place: guard.place, line: guard.line });
      if (row?.because.some((entry) => entry.kind === 'otherQueries')) {
        const shared = context.shared(node.on, node.name);
        if (shared.length) {
          const named = listed(shared, 3);
          const label = `for other queries (${node.on}.${node.name}): `;
          parts.push({ place: label + named.place, line: label + named.line });
        }
      }
      out.push({
        text, depth, open: node.children.length > 0, notes,
        ...(parts.length ? { provenance: parts.map((part) => part.place).join(' · '), lines: parts.map((part) => part.line).join(' · ') } : {}),
      });
      if (node.children.length) emit(node.children, depth + 1, node.list ? [...lists, { label, path: node.path, limit: limitedBy.limit.limit }] : lists, node, own);
    }
  };
  emit(top, 1, []);
  return out;
}

function namedType(type: unknown): string | undefined {
  let current = type as { ofType?: unknown; name?: string } | undefined;
  while (current && current.ofType) current = current.ofType as typeof current;
  return current?.name;
}
