import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  getOperationAST,
  Kind,
  parse,
  print,
  separateOperations,
  validate,
  type DocumentNode,
  type GraphQLSchema,
  type SelectionSetNode,
} from 'graphql';
import type { LinkedOperation } from '../../src/index.ts';

const queries = [
  'BaseChannels',
  'ChannelBySlug',
  'ChannelsListShippingCoverage',
  'WarehouseStockCount',
  'WarehouseChannelMembershipCounts',
  'WarehouseChannelMembershipMatrix',
  'ProductCount',
  'CategoryChildren',
  'RootCategories',
];

/** Expand the plain fragments in these queries. Compare field paths including arguments,
 * ignoring aliases, selection order, duplicate key fields and urql's __typename. */
export function selections(document: DocumentNode): string[] {
  const fragments = new Map<string, SelectionSetNode>();
  for (const def of document.definitions) {
    if (def.kind === Kind.FRAGMENT_DEFINITION) fragments.set(def.name.value, def.selectionSet);
  }
  const paths = new Set<string>();
  function visit(set: SelectionSetNode, prefix: string) {
    for (const selection of set.selections) {
      assert(!selection.directives?.length, 'unexpected conditional selection');
      if (selection.kind === Kind.FRAGMENT_SPREAD) {
        visit(fragments.get(selection.name.value)!, prefix);
        continue;
      }
      assert.equal(selection.kind, Kind.FIELD);
      if (selection.name.value === '__typename') continue;
      const args = selection.arguments
        ?.map((arg) => print(arg))
        .sort()
        .join(', ');
      const path = prefix + selection.name.value + (args ? '(' + args + ')' : '');
      if (selection.selectionSet) visit(selection.selectionSet, path + '.');
      else paths.add(path);
    }
  }
  const operations = document.definitions.filter((def) => def.kind === Kind.OPERATION_DEFINITION);
  assert.equal(operations.length, 1);
  assert.equal(operations[0]!.operation, 'query');
  visit(operations[0]!.selectionSet, '');
  return [...paths].sort();
}

/** Use the actual checked-in gql templates as the reference. Never evaluate dashboard code. */
export function reference(src: string, schema: GraphQLSchema) {
  const templates: string[] = [];
  for (const file of [
    'categories/queries',
    'channels/queries',
    'warehouses/queries',
    'products/queries',
    'fragments/categories',
    'fragments/channels',
    'fragments/pageInfo',
  ]) {
    const source = readFileSync(join(src, file + '.ts'), 'utf8');
    for (const match of source.matchAll(/gql`([^`]*)`/g)) templates.push(match[1]!);
  }
  const documents = separateOperations(parse(templates.join('\n')));
  const expected = new Map<string, string[]>();
  for (const name of queries) {
    const doc = documents[name];
    assert(doc, 'missing Saleor operation ' + name);
    assert.deepEqual(validate(schema, doc), []);
    expected.set('Dashboard_' + name + 'Query', selections(doc));
  }
  return (operations: readonly LinkedOperation[], edited = false) => {
    assert.deepEqual(operations.map((op) => op.name).sort(), [...expected.keys()].sort());
    let fields = 0;
    for (const op of operations) {
      const doc = parse(op.sent);
      assert.deepEqual(validate(schema, doc), []);
      // These ports pass parameters directly and keep the original variable names.
      const variables = getOperationAST(doc)!.variableDefinitions ?? [];
      assert.deepEqual(op.variables.map((v) => v.name).sort(), variables.map((v) => v.variable.name.value).sort());
      for (const variable of op.variables) assert.equal(variable.expr, variable.name, op.name);
      const paths = [...expected.get(op.name)!];
      if (edited && ['Dashboard_RootCategoriesQuery', 'Dashboard_CategoryChildrenQuery'].includes(op.name)) {
        const name = paths.find((path) => path.endsWith('.node.name'));
        assert(name);
        paths.push(name.replace(/name$/, 'slug'));
      }
      assert.deepEqual(selections(doc), paths.sort(), op.name);
      fields += paths.length;
    }
    return fields;
  };
}
