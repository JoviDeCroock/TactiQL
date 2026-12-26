/**
 * A query's `stableUnder`, written where the query is (`startQuery({ stableUnder })`,
 * `defineQuery(fn, { stableUnder })`): the compiler reads the array there and carries it in the
 * artifact with what the query's lists are asked by (`pagedBy`), decides the query's list after a
 * mutation as a feed's pages in `tactiql print`, and says what it cannot read or what names no
 * field of the list's items (TACTIQL1373).
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { afterMutationLines, Compiler, resolveConfig, type BackendName, type Diagnostic } from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');
const path = join(root, 'src', 'recipes', 'recipe.tsx');

const list = (
  options: string,
  row = "{todo.text} {todo.done ? 'x' : 'o'}",
) => `import { startMutation, startQuery } from '../graphql';

export function Todos() {
  const query = startQuery(${options});
  const mutation = startMutation();
  const rename = async (id: string) => {
    const saved = await mutation.updateTodo({ input: { id, text: 'renamed' } });
    console.log(saved?.text, saved?.done);
  };
  return <ul>{query.todos({ limit: 5 }).map((todo) => <li key={todo.id} onClick={() => void rename(todo.id)}>${row}</li>)}</ul>;
}
`;

const shown = (diagnostics: readonly Diagnostic[]) =>
  diagnostics
    .filter((each) => each.code === 'TACTIQL1373')
    .map((each) => `${each.severity} [${each.recipe}] ${each.message}`);

describe.each<BackendName>(['typescript', 'tsrs'])("a query's stableUnder, on %s", (backend) => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(
      resolveConfig({ root, tsconfig: 'tsconfig.recipes.json', schema: 'schema.graphql', backend }),
    );
  }, compileLimit(6));
  afterAll(() => compiler?.close());
  const compile = (source: string) => compiler.transform(path, source)!;

  it('is carried in the artifact of startQuery({ stableUnder }), with the arguments down to its list', () => {
    const result = compile(list("{ stableUnder: ['done'] }"));
    expect(shown(result.diagnostics)).toEqual([]);
    expect(result.code).toContain('"stableUnder":["done"]');
    expect(result.code).toContain('"pagedBy":["limit"]');
    // A query without it carries neither.
    const plain = compile(list(''));
    expect(plain.code).not.toContain('stableUnder');
    expect(plain.code).not.toContain('pagedBy');
  });

  it('is carried in the artifact of defineQuery(fn, { stableUnder }), which every reader of the definition gets', () => {
    const result = compile(`import { defineQuery, startQuery } from '../graphql';

export const recent = defineQuery((query, limit: number) => query.todos({ limit }), { stableUnder: ['done', 'text'] });

export function Recent() {
  const todos = startQuery(recent, 5);
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text} {todo.done ? 'x' : 'o'}</li>)}</ul>;
}
`);
    expect(result.diagnostics.filter((each) => each.severity === 'error')).toEqual([]);
    expect(result.code).toContain('"stableUnder":["done","text"]');
    expect(result.code).toContain('"pagedBy":["limit"]');
  });

  it("decides the query's list after a mutation as a feed's pages, in tactiql print's words of a query", () => {
    const result = compile(list("{ stableUnder: ['done'] }"));
    const query = result.operations.find((operation) => operation.kind === 'query')!;
    const mutation = result.operations.find((operation) => operation.kind === 'mutation')!;
    expect(query.stableUnder).toEqual(['done']);
    expect(query.listedBy).toEqual(['limit']);
    const { rows } = compiler.afterMutation(mutation, [query]);
    expect(afterMutationLines('updateTodo', rows, 0)[1]).toBe(
      `#   ${query.name}: asked again: list of Todo (a query whose stableUnder does not name text: asked when the result has an item its list does not hold, or its text is not what the list shows)`,
    );
  });

  it('says a stableUnder it cannot read, where it is written (TACTIQL1373): never a list asked as any list without a word', () => {
    expect(shown(compile(`const fields = ['done'];\n${list('{ stableUnder: fields }')}`).diagnostics)).toEqual([
      expect.stringMatching(
        /^error \[literal\] The stableUnder of \w+ is not an array written in the call: the compiler reads it where startQuery\(\) is written/,
      ),
    ]);
    expect(shown(compile(`const options = { stableUnder: ['done'] };\n${list('{ ...options }')}`).diagnostics)).toEqual(
      [expect.stringMatching(/^error \[literal\] The stableUnder of \w+ is in a spread:/)],
    );
    expect(shown(compile(`const options = { stableUnder: ['done'] };\n${list('options')}`).diagnostics)).toEqual([
      expect.stringMatching(
        /^error \[literal\] The stableUnder of \w+ is in options the call does not write as an object literal:/,
      ),
    ]);
    // Options whose type has no stableUnder are read as before.
    expect(shown(compile(`const options = { pollInterval: 1000 };\n${list('options')}`).diagnostics)).toEqual([]);
    expect(
      shown(
        compile(`import { defineQuery } from '../graphql';
const fields = ['done'];
export const recent = defineQuery((query, limit: number) => query.todos({ limit }), { stableUnder: fields });
`).diagnostics,
      ),
    ).toEqual([
      expect.stringMatching(
        /^error \[literal\] The stableUnder of \w+ is not an array written in the call: the compiler reads it where defineQuery\(\) is written/,
      ),
    ]);
  });

  it("says a field its list's items do not have (an error: a typo would read as stable), one the list does not show (a warning), and a query without a list", () => {
    expect(shown(compile(list("{ stableUnder: ['dnoe'] }")).diagnostics)).toEqual([
      expect.stringMatching(
        /^error \[field-of-type\] \w+ declares stableUnder naming dnoe, which its list's Todo does not have: .*"done"/,
      ),
    ]);
    expect(shown(compile(list("{ stableUnder: ['done'] }", '{todo.text}')).diagnostics)).toEqual([
      expect.stringMatching(
        /^warning \[selected-field\] \w+ declares stableUnder naming Todo\.done, which its list does not select:/,
      ),
    ]);
    // A key field is always selected.
    expect(shown(compile(list("{ stableUnder: ['id'] }", '{todo.text}')).diagnostics)).toEqual([]);
    expect(
      shown(
        compile(`import { startQuery } from '../graphql';

export function One() {
  const query = startQuery({ stableUnder: ['done'] });
  return <p>{query.todo({ id: '1' })?.text}</p>;
}
`).diagnostics,
      ),
    ).toEqual([
      expect.stringMatching(/^error \[leave-out\] \w+ declares stableUnder, and has no list it can leave alone:/),
    ]);
  });
});
