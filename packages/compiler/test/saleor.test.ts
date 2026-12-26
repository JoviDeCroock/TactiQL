import { parse } from 'graphql';
import { expect, it } from 'vitest';
import { selections } from '../bench/saleor/compare.ts';

it('compares paths through fragments and aliases, including the arguments on each parent', () => {
  const paths = selections(
    parse(`
    query List($after: String) {
      firstPage: categories(first: 10, level: 0) { edges { node { id ...Row } } }
      nextPage: categories(level: 0, after: $after) { edges { node { ...Row } } }
    }
    fragment Row on Category { __typename id name }
  `),
  );
  expect(paths).toEqual([
    'categories(after: $after, level: 0).edges.node.id',
    'categories(after: $after, level: 0).edges.node.name',
    'categories(first: 10, level: 0).edges.node.id',
    'categories(first: 10, level: 0).edges.node.name',
  ]);
});

it('refuses to count a conditional selection as an unconditional field', () => {
  expect(() => selections(parse('query Q($show: Boolean!) { channel { name @include(if: $show) } }'))).toThrow(
    'unexpected conditional selection',
  );
});
