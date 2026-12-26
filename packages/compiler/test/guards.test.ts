/**
 * A guard the compiler drops is said everywhere it could be asked (fixtures/guards: one
 * component per way to write a guard). A guard a query cannot compute where it starts is
 * not an `@include`: what it guards is fetched whatever it says. `print --fields` names it on
 * every field (`ignoredGuard`), `why` on the read and on the guard itself.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  Compiler,
  fieldModules,
  guardedFields,
  operationFields,
  readIndex,
  resolveConfig,
  why,
  type FieldRow,
} from '../src/index.ts';
import type { BackendName } from '../src/checker/backend.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'guards');
const rows = join(root, 'src', 'guards', 'rows.tsx');
const details = join(root, 'src', 'guards', 'Details.tsx');
const keyed = join(root, 'src', 'guards', 'keyed.tsx');

describe.each<BackendName>(['typescript', 'tsrs'])('a dropped guard, on %s', (backend) => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
  }, compileLimit(1));
  afterAll(() => compiler.close());

  const fields = (name: string) => {
    const operation = compiler.check().operations.find((each) => each.name === `rows_${name}Query`)!;
    return operationFields(compiler, operation, readIndex(compiler, fieldModules([operation])));
  };
  /** Each field fetched whatever a guard says: `path: guard @line (why) around site, every item of list`. */
  const ignored = (name: string) => {
    const result = fields(name);
    const out: Record<string, string> = {};
    for (const row of result.rows as FieldRow[]) {
      for (const entry of row.because) {
        if (!('ignoredGuard' in entry) || !entry.ignoredGuard) continue;
        const guard = entry.ignoredGuard;
        out[row.path] =
          `${guard.text} @${guard.line} (${guard.why})${guard.site ? ` around ${guard.site.text}` : ''}${guard.passed ? ` given ${guard.passed.text} @${guard.passed.line}` : ''}${guard.list ? `, every item of ${guard.list}` : ''}`;
      }
    }
    return out;
  };
  const when = (name: string) =>
    Object.fromEntries(
      fields(name)
        .rows.filter((row) => row.when)
        .map((row) => [row.path, row.when]),
    );

  it('keeps a prop, or state declared before startQuery(), as @include: nothing to say', () => {
    for (const name of ['PropBefore', 'StateBefore', 'ArgFromProp']) {
      expect(ignored(name), name).toEqual({});
      expect(when(name)['todo_58c353e4.comments_253c1bf9'], name).toBe('$open');
    }
  });

  it('names state declared after startQuery() on every field of the fragment it guards, with the line', () => {
    expect(ignored('StateAfter')).toEqual({
      'todo_58c353e4.comments_253c1bf9':
        'open @26 (declared at line 24, after startQuery()) around <Details todo={todo} />',
      'todo_58c353e4.comments_253c1bf9.body':
        'open @26 (declared at line 24, after startQuery()) around <Details todo={todo} />',
      'todo_58c353e4.text': 'open @26 (declared at line 24, after startQuery()) around <Details todo={todo} />',
    });
  });

  it('names a call, query data and a comparison with query data, for every item of the list', () => {
    expect(ignored('Called')['todos_eae30699.text']).toBe(
      'isAdmin() @35 (a call) around <Details todo={todo} />, every item of todos',
    );
    // `if (todo.done) return <li><Details todo={todo} /></li>`: the other branch reads `text` too.
    expect(ignored('OfData')).toEqual({
      'todos_eae30699.comments_253c1bf9':
        'todo.done @47 (query data) around <Details todo={todo} />, every item of todos',
      'todos_eae30699.comments_253c1bf9.body':
        'todo.done @47 (query data) around <Details todo={todo} />, every item of todos',
    });
    expect(ignored('Selected')['todos_eae30699.text']).toBe(
      'selected === todo.id @61 (query data) around <Details todo={todo} />, every item of todos',
    );
  });

  it("names a fragment's prop given query data, at the fragment's guard, with what its caller passes", () => {
    expect(ignored('ArgFromData')['todos_eae30699.comments_253c1bf9']).toBe(
      'detailed @15 (query data) around <Details todo={todo} /> given todo.done @80, every item of todos',
    );
  });

  it("names a fragment's own state, around the spread it guards", () => {
    expect(ignored('FragmentState')['todo_58c353e4.text']).toBe(
      'open @21 (local state) around <Details todo={todo} />',
    );
  });

  it('names a guard around a function given the data, and a list read under one', () => {
    expect(ignored('HookAndFunction')).toEqual({
      'todos_eae30699.tags': 'todo.done @99 (query data) around summary(todo), every item of todos',
      'todos_eae30699.text': 'todo.done @99 (query data) around summary(todo), every item of todos',
    });
    // The list is under the guard: not "every item of comments".
    expect(ignored('ListUnderState')['todo_58c353e4.comments_6b375b7f.body']).toBe(
      'open @110 (declared at line 108, after startQuery())',
    );
  });

  it('says nothing of a guard on whether the object is there', () => {
    expect(ignored('Exists')).toEqual({});
  });

  it('groups the fields by guard for the summary of print', () => {
    const { guards, ignoredGuards } = fields('StateAfter');
    expect(ignoredGuards).toBe(3);
    expect(guards.map(({ guard, paths }) => `${guard.text} @${guard.line}: ${paths.join(', ')}`)).toEqual([
      'open @26: todo_58c353e4.comments_253c1bf9, todo_58c353e4.comments_253c1bf9.body, todo_58c353e4.text',
    ]);
  });

  it('says on a read inside the fragment which operations fetch it whatever which guard says', () => {
    const result = why(compiler, details, 7, 17)!;
    const dropped = Object.fromEntries(
      result.operations.map((inclusion) => [
        inclusion.operation.name,
        (inclusion.dropped ?? []).map(
          (guard) => `${guard.text} (${guard.why})${guard.list ? ` every ${guard.list}` : ''}`,
        ),
      ]),
    );
    expect(dropped).toMatchObject({
      rows_PropBeforeQuery: [],
      rows_StateAfterQuery: ['open (declared at line 24, after startQuery())'],
      rows_CalledQuery: ['isAdmin() (a call) every todos'],
      rows_OfDataQuery: ['todo.done (query data) every todos'],
      rows_ArgFromPropQuery: [],
      rows_ArgFromDataQuery: ['detailed (query data) every todos'],
      rows_FragmentStateQuery: ['open (local state)'],
      rows_ExistsQuery: [],
    });
  });

  it("says on the guard what it does not decide, also on the value passed for a fragment's guard", () => {
    const at = (file: string, line: number, column?: number) =>
      guardedFields(compiler, file, line, column).map(
        (entry) =>
          `${entry.operation}: ${entry.guard.text} (${entry.guard.why}): ${entry.fields.map((field) => field.path).join(', ')}`,
      );
    expect(at(rows, 26, 25)).toEqual([
      'rows_StateAfterQuery: open (declared at line 24, after startQuery()): todo_58c353e4.text, todo_58c353e4.comments_253c1bf9, todo_58c353e4.comments_253c1bf9.body',
    ]);
    expect(at(rows, 47, 13)).toEqual([
      'rows_OfDataQuery: todo.done (query data): todos_eae30699.comments_253c1bf9, todos_eae30699.comments_253c1bf9.body',
    ]);
    // `detailed={todo.done}`: asked where it is passed, and where the fragment tests it.
    const passed =
      'rows_ArgFromDataQuery: detailed (query data): todos_eae30699.text, todos_eae30699.comments_253c1bf9, todos_eae30699.comments_253c1bf9.body';
    expect(at(rows, 80)).toEqual([passed]);
    expect(at(details, 15, 22)).toEqual([passed]);
    // A guard every operation keeps: nothing.
    expect(at(rows, 10)).toEqual([]);
  });

  const notes = () =>
    compiler
      .notes(compiler.check().operations)
      .map(
        (diagnostic) =>
          `${diagnostic.severity} ${diagnostic.code}[${diagnostic.recipe}] ${diagnostic.file.slice(root.length + 1)}:${diagnostic.line}:${diagnostic.column}`,
      );

  it('notes a guard dropped around a spread, a list or a field with arguments; a call that could move says the const to declare', () => {
    expect(notes()).toEqual([
      'note TACTIQL1342[compute-before] src/guards/rows.tsx:26:24',
      'note TACTIQL1342[compute-before] src/guards/rows.tsx:35:28',
      'note TACTIQL1342[own-query] src/guards/rows.tsx:47:13',
      'note TACTIQL1342[own-query] src/guards/rows.tsx:61:28',
      'note TACTIQL1342[own-query] src/guards/rows.tsx:80:58',
      'note TACTIQL1342[own-query] src/guards/Details.tsx:21:16',
      'note TACTIQL1342[own-query] src/guards/rows.tsx:99:28',
      'note TACTIQL1342[compute-before] src/guards/rows.tsx:110:23',
    ]);
  });

  it('says in the note which of the two behaviours state declared after startQuery() has, and that moving the line changes it', () => {
    const note = compiler.notes(compiler.check().operations).find((diagnostic) => diagnostic.line === 26)!;
    expect(note.message).toBe(
      '"open" is declared at line 24, after startQuery(), so the query cannot keep it as a condition: what <Details todo={todo} /> reads ' +
        '(text, comments) is fetched whatever it says. Declared before startQuery(), it would be @include: fetched only while it holds, and the ' +
        'whole query asked again each time it changes. Or have Details read todo again by its key, const more = startQuery(todo) in it, and read ' +
        'from more: a request of its own, sent only where it is shown, or keep it with // tactiql-ignore TACTIQL1342 on the line before.',
    );
  });

  it('leaves out a note under a tactiql-ignore comment for its code, and only there', () => {
    const text = readFileSync(rows, 'utf8');
    const ignored = text.replace(
      '        if (todo.done) return',
      '        // tactiql-ignore TACTIQL1342: shown at once\n        if (todo.done) return',
    );
    try {
      compiler.transform(rows, ignored);
      const codes = compiler
        .notes(compiler.check().operations)
        .filter((diagnostic) => diagnostic.file === rows)
        .map((diagnostic) => diagnostic.line);
      // OfData's note (line 47, now 48) is gone; the others stay.
      expect(codes).toEqual([26, 35, 62, 81, 100, 111]);
    } finally {
      compiler.transform(rows, text);
    }
  });

  it('warns of a key typed so that it names an object or a list field (TACTIQL1343), and selects what it did', () => {
    const result = compiler.transform(keyed)!;
    const wide = result.diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1343');
    expect(
      wide.map((diagnostic) => `${diagnostic.severity}[${diagnostic.recipe}] ${diagnostic.line}:${diagnostic.column}`),
    ).toEqual([
      'warning[narrow-key] 14:97', // comment[k], k: keyof Comment
      'warning[narrow-key] 29:39', // comment[key] in by(key: keyof Comment), passed 'body' by its only call
      'warning[narrow-key] 22:13', // const { [k]: value } = comment
    ]);
    expect(wide[0]!.message).toBe(
      '"comment[k]" can read 3 fields of Comment by "k" (author, body, id), so each is selected wherever this is read, "author" with its ' +
        "key fields and what is read from it, a list for every item. Type the key as the names of the fields it reads (for example 'body' | 'id'), or read each field by name.",
    );
    // A value taken by that key and serialized (`String(value)`): TACTIQL1096 says the key's fix, which type-checks (was
    // `{ name: value.name }`, which does not on a value that may be a string).
    const serialized = result.diagnostics.find((diagnostic) => diagnostic.code === 'TACTIQL1096')!;
    expect(`${serialized.line}:${serialized.column}`).toBe('23:41');
    expect(serialized.message).toContain(
      '"value" is taken by "k", which can name object fields (TACTIQL1343, line 22): type "k" as the names of the fields it reads (for example \'body\' | \'id\'), so that "value" is never an object.',
    );
    // What is selected does not change: each field the key's type allows, the author by its key fields.
    const documents = Object.fromEntries(
      result.operations.map((operation) => [operation.name, operation.document.replace(/\s+/g, ' ')]),
    );
    expect(documents.keyed_WideQuery).toContain('comments(first: 3) { __typename author { __typename id } body id }');
    // A narrow key, and one naming three scalars and __typename: nothing to say.
    expect(documents.keyed_NarrowQuery).toContain('{ __typename done id text }');
    expect(documents.keyed_ScalarsQuery).toContain('{ __typename done id text }');
  });
});

describe("the config's diagnostics", () => {
  it(
    'turns a note off by its code, and refuses a value other than off or a key that is not a code',
    async () => {
      const compiler = await Compiler.create(
        resolveConfig({
          root,
          schema: 'schema.graphql',
          backend: 'typescript',
          diagnostics: { TACTIQL1342: 'off', TACTIQL1343: 'off' },
        }),
      );
      try {
        const checked = compiler.check();
        const codes = new Set(
          [...checked.diagnostics, ...compiler.notes(checked.operations)].map((diagnostic) => diagnostic.code),
        );
        expect(codes.has('TACTIQL1342')).toBe(false);
        expect(codes.has('TACTIQL1343')).toBe(false);
        // What the config does not name stays: the String() of a key's value (keyed.tsx).
        expect(codes.has('TACTIQL1096')).toBe(true);
      } finally {
        compiler.close();
      }
      expect(() =>
        resolveConfig({ root, schema: 'schema.graphql', diagnostics: { TACTIQL1342: 'warning' as 'off' } }),
      ).toThrow(
        `tactiql: "diagnostics" sets TACTIQL1342 to "warning". The settings are 'off' and 'error': { TACTIQL1342: 'off' } leaves it out, { TACTIQL1342: 'error' } reports it as an error.`,
      );
      expect(() => resolveConfig({ root, schema: 'schema.graphql', diagnostics: { guards: 'off' } })).toThrow(
        /"guards", which is not a code/,
      );
      // A code of the right shape that tactiql does not have: the nearest named, a swap of two digits before another digit.
      expect(() => resolveConfig({ root, schema: 'schema.graphql', diagnostics: { TACTIQL1324: 'off' } })).toThrow(
        'tactiql: "diagnostics" has "TACTIQL1324", which is no code tactiql has (the nearest is "TACTIQL1342"). Run "tactiql explain" for the list.',
      );
      expect(() => resolveConfig({ root, schema: 'schema.graphql', diagnostics: { TACTIQL1910: 'off' } })).toThrow(
        'tactiql: "diagnostics" has "TACTIQL1910", which is no code tactiql has (the nearest are "TACTIQL1010" and "TACTIQL1110"). Run "tactiql explain" for the list.',
      );
      // A code by the name it had before the rename: the name it has now.
      expect(() => resolveConfig({ root, schema: 'schema.graphql', diagnostics: { NOGQL1342: 'off' } })).toThrow(
        `tactiql: "diagnostics" has "NOGQL1342": tactiql's codes are named TACTIQL now. Write "TACTIQL1342": { TACTIQL1342: 'off' }.`,
      );
      expect(() => resolveConfig({ root, schema: 'schema.graphql', diagnostics: { NOGQL1999: 'off' } })).toThrow(
        `tactiql: "diagnostics" has "NOGQL1999": tactiql's codes are named TACTIQL now, and TACTIQL1999 is no code tactiql has (the nearest is "TACTIQL1099"). Run "tactiql explain" for the list.`,
      );
    },
    compileLimit(1),
  );
});
