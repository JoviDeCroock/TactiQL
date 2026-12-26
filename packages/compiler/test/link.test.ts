import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSchema } from 'graphql';
import { describe, expect, it } from 'vitest';
import { NOTHING_PASSED } from '../src/analysis/analyze-tables.ts';
import { createSelectionSet, type OperationIR } from '../src/ir.ts';
import { Linker } from '../src/link/link.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');
const schema = buildSchema(readFileSync(join(root, 'schema.graphql'), 'utf8'));

/** A query spreading a fragment that no module defines. */
const operation = (): OperationIR => {
  const set = createSelectionSet('Query');
  const todos = createSelectionSet('Todo');
  todos.spreads.set('/app/src/Row.tsx#Row_todo', {
    name: 'Row_todo',
    file: '/app/src/Row.tsx',
    cond: null,
    passed: NOTHING_PASSED,
    start: 0,
    end: 0,
  });
  set.fields.set('todos', { name: 'todos', key: 'todos', args: [], cond: null, set: todos });
  return {
    kind: 'operation',
    operation: 'query',
    name: 'ListQuery',
    file: '/app/src/List.tsx',
    set,
    variables: [],
    start: 0,
    end: 0,
    argsStart: 0,
  };
};

describe('linker', () => {
  it('says what is missing when a spread fragment was not found: a module out of the project, or a compiler bug', () => {
    const link = (inProject: boolean) =>
      new Linker({ schema, fragmentOf: () => undefined, inProject: () => inProject, position: () => '' }).link(
        operation(),
        'inline',
      ).problems;
    const outside = link(false);
    expect(outside.map((problem) => problem.code)).toEqual(['TACTIQL2004']);
    // The registry's recipe (include the module in tsconfig.json) is the help.
    expect(outside[0]!.help).toBeUndefined();
    const inside = link(true);
    expect(inside.map((problem) => problem.code)).toEqual(['TACTIQL2004']);
    expect(inside[0]!.message).toContain(
      'that module is part of the project, and its analysis made no fragment of that name',
    );
    expect(inside[0]!.help).toContain('This is a compiler bug, not a problem with your setup');
    expect(inside[0]!.help).not.toContain('tsconfig');
    // A module whose analysis reported an error: that error is the cause, reported in that module.
    const failed = new Linker({
      schema,
      fragmentOf: () => undefined,
      inProject: () => true,
      failed: () => true,
      position: () => '',
    }).link(operation(), 'inline');
    expect(failed.problems).toEqual([]);
    // And named, so the operation depends on it: `check` of the spreading module alone reaches that error.
    expect(failed.failedModules).toEqual(['/app/src/Row.tsx']);
  });
});
