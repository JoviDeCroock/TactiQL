import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  Compiler,
  fieldModules,
  loadConfig,
  queryOpportunities,
  readIndex,
  type LinkedOperation,
} from '../src/index.ts';
import { compileLimit } from '../../../vitest.shared.ts';

it(
  'matches only compatible roots and skips lists with shared or unattributed reads',
  async () => {
    const compiler = await Compiler.create(await loadConfig(join(import.meta.dirname, '../../../examples/todos')));
    try {
      const details = compiler.check().operations.find((op) => op.name === 'details_todoDetailsQuery')!;
      const query = (name: string, variables = '$id: ID!', selection = 'todo(id: $id) { id }'): LinkedOperation => ({
        ...details,
        name,
        document: `query ${name}(${variables}) { ${selection} }`,
      });
      const candidates: LinkedOperation[] = [
        query('First'),
        query('Second', '$id: ID!, $count: Int', 'item: todo(id: $id) { comments(first: $count) { id } }'),
        query('Default', '$id: ID! = "a"'),
        query('AnotherType', '$id: ID = "a"'),
        query('Guard', '$id: ID!, $show: Boolean!', 'todo(id: $id) @include(if: $show) { id }'),
        { ...query('Pages'), pagedBy: ['id'] },
        { ...query('Derived'), derived: true, document: '' },
        { ...query('Test'), test: true },
        { ...query('Write'), kind: 'mutation' },
      ];
      expect(queryOpportunities(compiler, candidates, new Map()).sharedRoots).toEqual([
        { field: 'todo(id: $id)', operations: ['First', 'Second'] },
      ]);

      const reads = readIndex(compiler, fieldModules([details]), { operations: [details] });
      const lists = () => queryOpportunities(compiler, [details], reads).readerLists;
      const initial = lists();
      expect(initial).toHaveLength(2);
      for (const { path, otherReaders } of initial) {
        const index = reads.get(details.name)!;
        const reason = index.get(path)!.find((r) => 'via' in r)!;
        // A child read by the second reader makes the whole list shared.
        index.set(path + '.id', [{ ...reason, via: otherReaders }]);
        expect(lists().some((list) => list.path === path)).toBe(false);
        // A read directly in the definition cannot be assigned to either reader.
        index.set(path + '.id', [{ ...reason, via: [] }]);
        expect(lists().some((list) => list.path === path)).toBe(false);
      }
    } finally {
      compiler.close();
    }
  },
  compileLimit(12),
);
