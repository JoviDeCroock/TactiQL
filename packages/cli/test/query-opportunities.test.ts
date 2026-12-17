import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';

const cwd = join(import.meta.dirname, '../../../examples/todos');
function print(...args: string[]) {
  const result = spawnSync(process.execPath, [join(import.meta.dirname, '../bin/tactiql.js'), 'print', ...args], { cwd, encoding: 'utf8' });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

it('reports matching roots and reader-specific lists without changing the selected queries', () => {
  const baseline = JSON.parse(print('--json'));
  expect(baseline).not.toHaveProperty('opportunities');
  const report = JSON.parse(print('--json', '--opportunities'));
  expect(report.operations).toEqual(baseline.operations);
  expect(report.diagnostics).toEqual(baseline.diagnostics);
  expect(report.opportunities.sharedRoots).toEqual(expect.arrayContaining([
    { field: 'todo(id: $id)', operations: ['details_todoDetailsQuery', 'pageQueries_todoCommentsQuery'] },
    { field: 'viewer', operations: ['TodoListQuery', 'useViewerQuery'] },
  ]));
  const reader = { operation: 'details_todoDetailsQuery', readBy: ['TodoDetails_todoDetails'], otherReaders: ['TodoPage_todoDetails'] };
  expect(report.opportunities.readerLists).toEqual([
    { ...reader, field: 'TodoConnection.edges', path: expect.stringMatching(/\.author\.todoPages_\w+\.edges$/) },
    { ...reader, field: 'Todo.comments(first: 5)', path: expect.stringMatching(/\.comments_\w+$/) },
  ]);
}, compileLimit(8));

it('compares only the named operations and explains the trade-off in text output', () => {
  const report = JSON.parse(print('details_todoDetailsQuery', '--opportunities', '--fields', '--json'));
  expect(report.opportunities.sharedRoots).toEqual([]);
  expect(report.opportunities.readerLists).toHaveLength(2);
  expect(report.operations[0].fields.length).toBeGreaterThan(0);
  const text = print('details_todoDetailsQuery', 'pageQueries_todoCommentsQuery', '--opportunities');
  expect(text).toContain('ask for todo(id: $id). Consider sharing a definition if the values, timing, cache policy and error boundaries agree.');
  expect(text).toContain('fetches Todo.comments(first: 5) for TodoPage_todoDetails because TodoDetails_todoDetails reads it');
}, compileLimit(8));
