/**
 * A shorter spelling of a query's document that asks for the same response.
 */
import {
  Kind, parse, print, TypeInfo, validate, visit, visitWithTypeInfo,
  type ASTNode, type EnumValueNode, type FieldNode, type GraphQLSchema, type ListValueNode, type ObjectValueNode,
  type SelectionNode, type SelectionSetNode,
} from 'graphql';
import { asSent } from './link-functions.ts';

/** A list or object value on one line, as urql prints it: `{term: $a}`, where graphql-js has `{ term: $a }` and breaks long ones. */
function onOneLine(node: ListValueNode | ObjectValueNode): EnumValueNode {
  const value = node.kind === Kind.LIST
    ? `[${node.values.map((item) => print(item)).join(', ')}]`
    : `{${node.fields.map((field) => `${field.name.value}: ${print(field.value)}`).join(', ')}}`;
  // Only to be printed: an enum's value is printed as it is.
  return { kind: Kind.ENUM, value };
}

/** The text urql sends for a document (see `asSent`), printed with graphql-js. */
const wireText = (ast: ASTNode): string =>
  asSent(print(visit(ast, { ListValue: { leave: onOneLine }, ObjectValue: { leave: onOneLine } })));

/**
 * Shorten only the wire copy of a validated query. The original spreads still identify
 * readers and specializations for verification, diagnostics, snapshots and incremental builds.
 * Return undefined when there is no saving or the original is the safer document to send.
 */
export function shorterQuery(schema: GraphQLSchema, document: string): string | undefined {
  if (!document.includes('fragment ')) return;
  const ast = parse(document, { noLocation: true });
  const operation = ast.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION);
  if (operation?.operation !== 'query') return;

  const fragments = new Map(ast.definitions.filter(d => d.kind === Kind.FRAGMENT_DEFINITION).map(f => [f.name.value, f]));
  const info = new TypeInfo(schema);
  const uses = new Map<string, number>();
  const inline = new Set<string>();
  let unsupported = false;
  visit(ast, visitWithTypeInfo(info, {
    Directive(node) {
      if (node.name.value !== 'include' && node.name.value !== 'skip') unsupported = true;
    },
    FragmentSpread(node) {
      const name = node.name.value;
      const fragment = fragments.get(name);
      uses.set(name, (uses.get(name) ?? 0) + 1);
      if (fragment && !node.directives?.length && !fragment.directives?.length &&
          fragment.typeCondition.name.value === info.getParentType()?.name) inline.add(name);
    },
  }));
  for (const [name, count] of uses) if (count !== 1) inline.delete(name);
  if (unsupported || !inline.size) return;

  // graphql-js and urql can still format a document differently (a block string). Only move
  // fields when what is printed here is exactly what urql would send.
  const original = asSent(document);
  if (wireText(ast) !== original) return;

  function rewrite(set: SelectionSetNode, prune: boolean): SelectionSetNode {
    const selections: SelectionNode[] = [];
    const fields = new Map<string, number>();
    function add(node: SelectionNode) {
      if (node.kind === Kind.FRAGMENT_SPREAD && inline.has(node.name.value)) {
        fragments.get(node.name.value)!.selectionSet.selections.forEach(add);
        return;
      }
      if (node.kind !== Kind.FIELD) {
        // A spread in between might also select this object. Moving later children
        // ahead of it can change the order of the response keys.
        fields.clear();
      } else {
        const key = node.alias?.value ?? node.name.value;
        const index = fields.get(key);
        if (index !== undefined) {
          const first = selections[index] as FieldNode;
          const head = (field: FieldNode) => print({ ...field, selectionSet: undefined, directives: [] });
          if (head(first) === head(node)) {
            const same = first.directives?.map(print).join(' ') === node.directives?.map(print).join(' ');
            if (!node.selectionSet && (same || (prune && !first.directives?.length))) return;
            if (same && first.selectionSet && node.selectionSet) {
              selections[index] = { ...first, selectionSet: {
                ...first.selectionSet, selections: [...first.selectionSet.selections, ...node.selectionSet.selections],
              } };
              return;
            }
          }
        }
        fields.set(key, selections.length);
      }
      selections.push(node);
    }
    set.selections.forEach(add);
    return { ...set, selections: selections.map(node => node.kind !== Kind.FRAGMENT_SPREAD && node.selectionSet
      ? { ...node, selectionSet: rewrite(node.selectionSet, prune) } : node) };
  }

  // Removing the last guarded read of a variable would leave an unused declaration.
  // Keep the variable contract (including defaults) and retry with exact matches only.
  for (const prune of [true, false]) {
    const definitions = ast.definitions.flatMap(d => {
      if (d.kind !== Kind.FRAGMENT_DEFINITION && d.kind !== Kind.OPERATION_DEFINITION) return [];
      if (d.kind === Kind.FRAGMENT_DEFINITION && inline.has(d.name.value)) return [];
      return [{ ...d, selectionSet: rewrite(d.selectionSet, prune) }];
    });
    const candidate = { ...ast, definitions };
    const sent = wireText(candidate);
    if (Buffer.byteLength(sent) >= Buffer.byteLength(original)) return;
    if (!validate(schema, candidate).length) return sent;
  }
}
