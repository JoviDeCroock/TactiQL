/**
 * A field the types of a union or interface return differently (`Run.status: RunStatus!`, `Backfill.status:
 * BulkStatus!`) has one response key in the document linking makes, as the code reads it by one name. GraphQL
 * rejects that: a response key has one shape wherever two selections can meet, also on types no object is both of.
 * The document that is sent selects each shape under a key of its own (`status_3f1c09ab: status`), and the runtime
 * gives the fields their names back in every result (`names` of the artifact, names.ts of the runtime). Code that
 * reads the document as it is sent looks the keys up in `names` too.
 */
import {
  getNamedType, isAbstractType, isCompositeType, isListType, isNonNullType, Kind, TypeInfo, visit, visitWithTypeInfo,
  type DocumentNode, type FieldNode, type GraphQLOutputType, type GraphQLSchema, type SelectionSetNode,
} from 'graphql';
import { hash } from './link-functions.ts';

export interface OwnNames {
  /** The document with a response key of its own for each field that needs one: the same text but for those keys. */
  readonly document: string;
  /** By each of these keys, the response key the code reads the field by. */
  readonly names: Readonly<Record<string, string>>;
}

/** The shape of a field's response as GraphQL compares them: its lists and non-nulls, and the scalar or enum it ends in. */
const shapeOf = (type: GraphQLOutputType): string =>
  isNonNullType(type) ? `${shapeOf(type.ofType)}!` : isListType(type) ? `[${shapeOf(type.ofType)}]` : isCompositeType(type) ? '{}' : type.name;

const keyOf = (field: FieldNode) => field.alias?.value ?? field.name.value;

/** Undefined when every response key of the document has one shape. `parsed` is `document` with its locations. */
export function ownNames(schema: GraphQLSchema, parsed: DocumentNode, document: string): OwnNames | undefined {
  const fragments = new Map(parsed.definitions.flatMap((each) => (each.kind === Kind.FRAGMENT_DEFINITION ? [[each.name.value, each.selectionSet] as const] : [])));
  /** Each field's shape, and where it stands among the shapes of its key: an interface's own field keeps its name. */
  const shapes = new Map<FieldNode, { shape: string; rank: string }>();
  const info = new TypeInfo(schema);
  visit(parsed, visitWithTypeInfo(info, {
    Field(node) {
      const type = info.getType();
      const parent = info.getParentType();
      if (type && parent) shapes.set(node, { shape: shapeOf(type), rank: `${isAbstractType(getNamedType(parent)) ? 0 : 1} ${parent.name}` });
    },
  }));

  const renamed = new Map<FieldNode, string>();
  const sentKey = (field: FieldNode) => renamed.get(field) ?? keyOf(field);
  const ids = new Map<SelectionSetNode, number>();
  const idOf = (set: SelectionSetNode) => {
    if (!ids.has(set)) ids.set(set, ids.size);
    return ids.get(set)!;
  };
  let met = new Set<string>();
  /** The fields of the selection sets that answer one object, by response key: each shape but the first gets its own. */
  const solve = (sets: readonly SelectionSetNode[]) => {
    const at = [...new Set(sets.map(idOf))].sort((a, b) => a - b).join();
    if (met.has(at)) return;
    met.add(at);
    const byKey = new Map<string, Set<FieldNode>>();
    const spread = new Set<string>();
    const collect = (set: SelectionSetNode) => {
      for (const selection of set.selections) {
        if (selection.kind === Kind.FIELD) {
          const key = sentKey(selection);
          let fields = byKey.get(key);
          if (!fields) byKey.set(key, (fields = new Set()));
          fields.add(selection);
        } else if (selection.kind === Kind.INLINE_FRAGMENT) collect(selection.selectionSet);
        else if (!spread.has(selection.name.value)) {
          spread.add(selection.name.value);
          const fragment = fragments.get(selection.name.value);
          if (fragment) collect(fragment);
        }
      }
    };
    sets.forEach(collect);
    for (const [key, fields] of byKey) {
      const byShape = new Map<string, FieldNode[]>();
      const first = new Map<string, string>();
      for (const field of fields) {
        const { shape, rank } = shapes.get(field) ?? { shape: '', rank: '' };
        const same = byShape.get(shape);
        if (same) same.push(field);
        else byShape.set(shape, [field]);
        const known = first.get(shape);
        if (known === undefined || rank < known) first.set(shape, rank);
      }
      const order = [...byShape.keys()].sort((a, b) => (`${first.get(a)} ${a}` < `${first.get(b)} ${b}` ? -1 : 1));
      for (const shape of order.slice(1)) for (const field of byShape.get(shape)!) renamed.set(field, `${key}_${hash(shape).slice(0, 8)}`);
      for (const same of byShape.values()) {
        const below = same.flatMap((field) => (field.selectionSet ? [field.selectionSet] : []));
        if (below.length) solve(below);
      }
    }
  };
  // A fragment spread at several places can get a key at one that another has to be looked at with again.
  for (let before = -1; before !== renamed.size;) {
    before = renamed.size;
    met = new Set();
    for (const each of parsed.definitions) if (each.kind === Kind.OPERATION_DEFINITION) solve([each.selectionSet]);
  }
  if (!renamed.size) return undefined;

  const names: Record<string, string> = {};
  let text = '';
  let end = 0;
  for (const [field, key] of [...renamed].sort(([a], [b]) => a.loc!.start - b.loc!.start)) {
    names[key] = keyOf(field);
    text += `${document.slice(end, field.loc!.start)}${key}: `;
    end = field.name.loc!.start;
  }
  return {
    document: text + document.slice(end),
    names: Object.fromEntries(Object.entries(names).sort(([a], [b]) => (a < b ? -1 : 1))),
  };
}
