/**
 * A mutation that returns no object, called without what it changes: nothing on screen changes and nothing is asked
 * again when it succeeds, which the call says (TACTIQL1374).
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');
const path = join(root, 'src', 'recipes', 'recipe.tsx');

const page = (
  body: string,
  imports = 'startMutation, startQuery',
  above = '',
) => `import { ${imports} } from '../graphql';
${above}
export function Todos({ router }: { router: { refresh(): void } }) {
  const query = startQuery();
  const mutation = startMutation();
  const options = { refetch: ['Todo' as const] };
  const remove = async (id: string) => {
    ${body}
  };
  return <ul onClick={() => router}>{query.todos({ limit: 5 }).map((todo) => <li key={todo.id} onClick={() => void remove(todo.id)}>{todo.text}{String(options)}</li>)}</ul>;
}
`;

describe.each<BackendName>(['typescript', 'tsrs'])('a mutation that returns no object, on %s', (backend) => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(
      resolveConfig({ root, tsconfig: 'tsconfig.recipes.json', schema: 'schema.graphql', backend }),
    );
  }, compileLimit(6));
  afterAll(() => compiler?.close());
  const said = (source: string) =>
    compiler
      .transform(path, source)!
      .diagnostics.map((each) => `${each.severity} ${each.code} [${each.recipe}] ${each.message}`);

  it('is a warning without what it changes, naming the options that say it', () => {
    for (const call of [
      'deleteTodo({ id })',
      'deleteTodo({ id }, {})',
      'deleteTodo({ id }, undefined)',
      "deleteTodo({ id }, { context: { url: '/b' } })",
    ]) {
      expect(said(page(`await mutation.${call};`)), call).toEqual([
        expect.stringMatching(
          /^warning TACTIQL1374 \[removes\] deleteTodo\(\) returns Boolean!, no object.*\{ refetch: \['Todo'\] \}/,
        ),
      ]);
    }
  });

  it('compiles the call as it is written: the field alone, without arguments and options', () => {
    expect(compiler.transform(path, page('await mutation.clearCompleted();'))!.code).toMatch(
      /await mutation\(\$\w+, "clearCompleted"\);/,
    );
  });

  it('is none with what it changes, or `refetch: false`', () => {
    for (const options of [
      "{ refetch: ['Todo'] }",
      '{ refetch: false }',
      "{ remove: { __typename: 'Todo', id } }",
      'options',
    ]) {
      expect(said(page(`await mutation.deleteTodo({ id }, ${options});`)), options).toEqual([]);
    }
  });

  it('is none where the function asks again itself, for a mutation that returns an object, and outside components', () => {
    expect(
      said(page('await mutation.deleteTodo({ id }); refetch(query);', 'refetch, startMutation, startQuery')),
    ).toEqual([]);
    expect(said(page('await mutation.deleteTodo({ id }); router.refresh();'))).toEqual([]);
    expect(said(page("await mutation.updateTodo({ input: { id, text: 'x' } });"))).toEqual([]);
    const connected = (use: string) => `import type { Client } from '@urql/core';
import { connect } from '../graphql';
export async function clean(client: Client) {
  const api = connect(client);
  ${use}
}
`;
    for (const use of [
      "await api.mutation.deleteTodo({ id: '1' });",
      "const { mutation } = api; await mutation.deleteTodo({ id: '1' });",
      "const mutate = api.mutation; await mutate.deleteTodo({ id: '1' });",
    ]) {
      expect(said(connected(use)), use).toEqual([]);
    }
  });
});
