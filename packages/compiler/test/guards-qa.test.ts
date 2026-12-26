/**
 * The guards a QA pass found said wrongly or not at all (fixtures/guards-qa, one module per
 * finding and its neighbours), on every surface a guard is said on: the rows of
 * `print --fields` (`ignoredGuard`), the summary of `print` (`guards`), `why` on the read
 * and on the guard, the note of `tactiql check` and what a dev server prints on a save.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  BuildSession,
  Compiler,
  fieldModules,
  guardedFields,
  operationFields,
  readIndex,
  resolveConfig,
  why,
  type BackendName,
  type FieldRow,
} from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'guards-qa');
const module = (name: string) => join(root, 'src', 'qa', `${name}.tsx`);

/** The line and column of the nth (from 0) place `needle` is written in a module. */
function at(name: string, needle: string, nth = 0): { line: number; column: number } {
  const text = readFileSync(module(name), 'utf8');
  let index = -1;
  for (let n = 0; n <= nth; n++) index = text.indexOf(needle, index + 1);
  if (index < 0) throw new Error(`no ${needle} in ${name}`);
  const before = text.slice(0, index).split('\n');
  return { line: before.length, column: before.at(-1)!.length + 1 };
}

describe.each<BackendName>(['typescript', 'tsrs'])('guards the QA pass found, on %s', (backend) => {
  let compiler: Compiler;
  let session: BuildSession;
  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
    session = new BuildSession({ config: { schema: 'schema.graphql', backend } });
    await session.start(root, { serve: true, production: false });
  }, compileLimit(1));
  afterAll(() => {
    compiler.close();
    session.close();
  });

  const place = (guard: { line: number; column: number }) => `@${guard.line}:${guard.column}`;
  /**
   * Every surface for a module: `fields` (path: guard @place (why)), `summary` (guard @place: paths),
   * `read` (why on the read: operation: dropped guards), `guard` (why on the guard: operation: guard: fields),
   * `notes` (code @place [recipe]), `dev` (what a dev server prints on a first save, and on a second).
   */
  const surfaces = (
    name: string,
    read: { line: number; column: number },
    guards: { line: number; column: number }[] = [],
  ) => {
    const file = module(name);
    const result = compiler.transform(file)!;
    const fields: string[] = [];
    const summary: string[] = [];
    for (const operation of result.operations) {
      const found = operationFields(compiler, operation, readIndex(compiler, fieldModules([operation])));
      for (const row of found.rows as FieldRow[]) {
        for (const entry of row.because) {
          if ('ignoredGuard' in entry && entry.ignoredGuard)
            fields.push(
              `${row.path}: ${entry.ignoredGuard.text} ${place(entry.ignoredGuard)} (${entry.ignoredGuard.why})`,
            );
        }
      }
      for (const { guard, paths } of found.guards) summary.push(`${guard.text} ${place(guard)}: ${paths.join(', ')}`);
    }
    const asked = why(compiler, file, read.line, read.column);
    const reads = (asked?.operations ?? []).map(
      (inclusion) =>
        `${inclusion.operation.name}: ${(inclusion.dropped ?? []).map((guard) => `${guard.text} ${place(guard)} (${guard.why})`).join('; ')}`,
    );
    const guarded = guards.flatMap((guard) =>
      guardedFields(compiler, file, guard.line, guard.column).map(
        (entry) =>
          `${entry.operation}: ${entry.guard.text} (${entry.guard.why}): ${entry.fields.map((field) => field.path).join(', ')}`,
      ),
    );
    const notes = compiler.notes(result.operations).map((note) => `${note.code} ${place(note)} [${note.recipe}]`);
    const text = readFileSync(file, 'utf8');
    const first = session.transform(file, text)?.notes.map((note) => `${note.code} ${place(note)}`) ?? [];
    const again = session.transform(file, text)?.notes.length ?? 0;
    return {
      documents: result.operations.map((operation) => operation.document.replace(/\s+/g, ' ').trim()),
      fields,
      summary,
      read: reads,
      guard: guarded,
      notes,
      dev: { first, again },
    };
  };

  it('#8: two guarded places that spread one fragment each say their guard', () => {
    const said = surfaces('f08', at('f08', 'todo.text'), [at('f08', 'todo.done &&'), at('f08', 'todo.priority')]);
    expect(said).toEqual({
      documents: [
        'query f08_AppQuery { todo { __typename done id priority ...f08_Details_todo } } fragment f08_Details_todo on Todo { __typename id text }',
      ],
      fields: ['todo.text: todo.done @8:13 (query data)', 'todo.text: todo.priority > 0 @8:51 (query data)'],
      summary: ['todo.done @8:13: todo.text', 'todo.priority > 0 @8:51: todo.text'],
      read: ['f08_AppQuery: todo.done @8:13 (query data)', 'f08_AppQuery: todo.priority > 0 @8:51 (query data)'],
      guard: [
        'f08_AppQuery: todo.done (query data): todo.text',
        'f08_AppQuery: todo.priority > 0 (query data): todo.text',
      ],
      notes: ['TACTIQL1342 @8:13 [own-query]', 'TACTIQL1342 @8:51 [own-query]'],
      dev: { first: ['TACTIQL1342 @8:13', 'TACTIQL1342 @8:51'], again: 0 },
    });
  });

  it('#8: three places, two guarded differently: each guard', () => {
    const said = surfaces('f08b', at('f08b', 'todo.text'), [at('f08b', 'todo.done &&'), at('f08b', 'todo.priority')]);
    expect(said.notes).toEqual([
      'TACTIQL1342 @9:6 [own-query]',
      'TACTIQL1342 @10:6 [own-query]',
      'TACTIQL1342 @11:6 [own-query]',
    ]);
    expect(said.read).toHaveLength(3);
  });

  it('#9: a guarded place and one that is not: the guard saves nothing, so nothing is said', () => {
    const said = surfaces('f09', at('f09', 'todo.text'), [at('f09', 'todo.done &&')]);
    expect(said).toEqual({
      documents: [
        'query f09_AppQuery { todo { __typename done id ...f09_Details_todo } } fragment f09_Details_todo on Todo { __typename id text }',
      ],
      fields: [],
      summary: [],
      read: ['f09_AppQuery: '],
      guard: [],
      notes: [],
      dev: { first: [], again: 0 },
    });
  });

  it('#9: three places of one fragment, two guarded differently and one not: nothing is said', () => {
    const said = surfaces('f09b', at('f09b', 'todo.text'), [at('f09b', 'todo.done &&'), at('f09b', 'todo.priority')]);
    expect({ ...said, documents: undefined }).toEqual({
      documents: undefined,
      fields: [],
      summary: [],
      read: ['f09b_AppQuery: '],
      guard: [],
      notes: [],
      dev: { first: [], again: 0 },
    });
  });

  it('a guard of query data is said only where deciding it first could leave a field out: not around what it reads, nor the items of a list it tests for size, nor a fallback field of the object its left side reads', () => {
    const said = surfaces('t1342', at('t1342', 'todo.summary'), [
      at('t1342', 'q.todos.length > 0'),
      at('t1342', 'q.todos.length > 1'),
      at('t1342', 'q.todos.some'),
      at('t1342', 'q.viewer.todoCount'),
    ]);
    // SameList and ReadAround say nothing; OnItems tests the items' data, OtherObject's fallback is on another object.
    expect(said).toMatchObject({
      fields: [
        'todos.comments_253c1bf9: q.todos.some((todo) => todo.done) @28:13 (query data)',
        'todo: q.viewer.todoCount > 0 @34:13 (query data)',
        'todo.comments_8cdfba64: q.viewer.todoCount > 0 @34:13 (query data)',
        'todo.comments_8cdfba64.text: q.viewer.todoCount > 0 @34:13 (query data)',
      ],
      summary: [
        'q.todos.some((todo) => todo.done) @28:13: todos.comments_253c1bf9',
        'q.viewer.todoCount > 0 @34:13: todo, todo.comments_8cdfba64, todo.comments_8cdfba64.text',
      ],
      read: ['t1342_ReadAroundQuery: '],
      guard: [
        't1342_OnItemsQuery: q.todos.some((todo) => todo.done) (query data): todos.comments_253c1bf9',
        't1342_OtherObjectQuery: q.viewer.todoCount > 0 (query data): todo, todo.comments_8cdfba64, todo.comments_8cdfba64.text',
      ],
      notes: ['TACTIQL1342 @28:13 [own-query]', 'TACTIQL1342 @34:13 [own-query]'],
      dev: { first: ['TACTIQL1342 @28:13', 'TACTIQL1342 @34:13'], again: 0 },
    });
  });

  it('an early return on data of the object the rest renders is said nowhere; one on another object is', () => {
    expect(
      compiler
        .notes(compiler.transform(module('t1342exit'))!.operations)
        .map((note) => `${note.code} ${place(note)} ${note.message.slice(1, note.message.indexOf('" is'))}`),
    ).toEqual(['TACTIQL1342 @14:7 q.viewer.todoCount === 0', 'TACTIQL1342 @14:7 q.viewer.todoCount === 0']);
  });

  /** The notes of each function of a module, by its line: `line: guard (why) [recipe]`. */
  const notesOf = (name: string) =>
    compiler
      .notes(compiler.transform(module(name))!.operations)
      .map(
        (note) =>
          `${note.line}:${note.column} [${note.recipe}] ${note.message.slice(0, note.message.indexOf(', so the query'))}`,
      );

  it('#10: a switch on query data says its guard on every surface', () => {
    const said = surfaces('f10', at('f10', 'todo.text'), [at('f10', 'todo.status')]);
    expect(said).toEqual({
      documents: [
        'query f10_AppQuery { todo { __typename id status ...f10_Details_todo } } fragment f10_Details_todo on Todo { __typename id text }',
      ],
      fields: ['todo.text: todo.status @8:11 (query data)'],
      summary: ['todo.status @8:11: todo.text'],
      read: ['f10_AppQuery: todo.status @8:11 (query data)'],
      guard: ['f10_AppQuery: todo.status (query data): todo.text'],
      notes: ['TACTIQL1342 @8:11 [own-query]'],
      dev: { first: ['TACTIQL1342 @8:11'], again: 0 },
    });
  });

  it('#10: a switch with fall-through, with default, on a prop; an else-if chain; a filter before a map', () => {
    expect(notesOf('n10').filter((note) => !/^4[4-9]|^5/.test(note))).toEqual([
      // A switch on a prop: kept by an if or ?:, not by a case.
      `7:11 [write-if] "mode" is tested by a switch case`,
      '12:11 [own-query] "todo.status" is query data, and a query cannot depend on its own answer',
      '23:11 [own-query] "todo.status" is query data, and a query cannot depend on its own answer',
      '32:12 [own-query] "todo.priority > 2" is query data, and a query cannot depend on its own answer',
      `31:7 [own-query] "todo.status === 'new'" is query data, and a query cannot depend on its own answer`,
      '38:38 [own-query] "item.done" is query data, and a query cannot depend on its own answer',
    ]);
    // A switch on __typename narrows (... on Todo): no guard.
    expect(notesOf('n10').filter((note) => Number(note.split(':')[0]) >= 57)).toEqual([]);
    expect(
      compiler.transform(module('n10'))!.operations.find((operation) => operation.name === 'n10_NarrowedQuery'),
    ).toBeDefined();
  });

  it('#22: an optional call of a reader chosen by query data says its guard on every surface', () => {
    const said = surfaces('f22', at('f22', 'todo.text', 1), [at('f22', 'todo.done')]);
    expect(said).toEqual({
      documents: [
        'query f22_AppQuery { todo { __typename done id ...f22_details_todo } } fragment f22_details_todo on Todo { __typename id text }',
      ],
      fields: ['todo.text: todo.done @8:11 (query data)'],
      summary: ['todo.done @8:11: todo.text'],
      read: ['f22_AppQuery: todo.done @8:11 (query data)'],
      guard: ['f22_AppQuery: todo.done (query data): todo.text'],
      notes: ['TACTIQL1342 @8:11 [own-query]'],
      dev: { first: ['TACTIQL1342 @8:11'], again: 0 },
    });
  });

  it('#22: ?. on a call, on a member and on an element of a value chosen by query data', () => {
    const fields = (line: number) => {
      const name = `n10_${{ 44: 'OptionalCall', 49: 'OptionalMember', 54: 'OptionalElement' }[line]}Query`;
      const operation = compiler.transform(module('n10'))!.operations.find((each) => each.name === name)!;
      return operationFields(compiler, operation, readIndex(compiler, fieldModules([operation]))).rows.flatMap((row) =>
        row.because.flatMap((entry) =>
          'ignoredGuard' in entry && entry.ignoredGuard
            ? [`${row.path}: ${entry.ignoredGuard.text} @${entry.ignoredGuard.line}`]
            : [],
        ),
      );
    };
    expect(fields(44)).toEqual(['todo.text: todo.done @44']);
    expect(fields(49)).toEqual(['todo.summary: todo.done @49']);
    expect(fields(54)).toEqual(['todo.summary: todo.done @54', 'todo.text: todo.done @54']);
    // A note for the reader (a spread); a scalar read alone is said in print --fields and why only.
    expect(notesOf('n10').filter((note) => /^4[4-9]|^5/.test(note))).toEqual([
      '44:11 [own-query] "todo.done" is query data, and a query cannot depend on its own answer',
    ]);
  });

  it('#17: a const computed from query data is query data, not a value to move before startQuery()', () => {
    const said = surfaces('f17', at('f17', 'todo.text'), [at('f17', 'open &&')]);
    expect(said).toEqual({
      documents: [
        'query f17_AppQuery { todo { __typename done id ...f17_Details_todo } } fragment f17_Details_todo on Todo { __typename id text }',
      ],
      fields: ['todo.text: open @9:10 (query data)'],
      summary: ['open @9:10: todo.text'],
      read: ['f17_AppQuery: open @9:10 (query data)'],
      guard: ['f17_AppQuery: open (query data): todo.text'],
      notes: ['TACTIQL1342 @9:10 [own-query]'],
      dev: { first: ['TACTIQL1342 @9:10'], again: 0 },
    });
  });

  it('#17: through two consts, query data; a const of a prop and a call declared after startQuery(): moving it before is the fix', () => {
    expect(notesOf('n17')).toEqual([
      '9:10 [own-query] "open" is query data, and a query cannot depend on its own answer',
      '15:10 [compute-before] "open" is declared at line 14, after startQuery()',
    ]);
  });

  it('#23: a prop beside query data in one guard is kept on the spread (@include), and only the query data is said', () => {
    const said = surfaces('f23', at('f23', 'todo.text'), [at('f23', 'open &&'), at('f23', 'todo.done')]);
    expect(said).toEqual({
      documents: [
        'query f23_AppQuery($open: Boolean!) { todo { __typename done @include(if: $open) id ...f23_Details_todo @include(if: $open) } } fragment f23_Details_todo on Todo { __typename id text }',
      ],
      fields: ['todo.text: todo.done @8:18 (query data)'],
      summary: ['todo.done @8:18: todo.text'],
      read: ['f23_AppQuery: todo.done @8:18 (query data)'],
      guard: ['f23_AppQuery: todo.done (query data): todo.text'],
      notes: ['TACTIQL1342 @8:18 [own-query]'],
      dev: { first: ['TACTIQL1342 @8:18'], again: 0 },
    });
  });

  it('#23: an early exit on !open || todo.done, three parts, and the same in a fragment: each part the query computes is kept', () => {
    const documents = compiler
      .transform(module('n23'))!
      .operations.map((operation) => operation.document.replace(/\s+/g, ' ').trim());
    expect(documents).toEqual([
      'query n23_ExitQuery($open: Boolean!) { todo { __typename done @include(if: $open) id ...n23_Details_todo @include(if: $open) } } fragment n23_Details_todo on Todo { __typename id text }',
      'query n23_ThreeQuery($open: Boolean!, $include: Boolean!) { todo { __typename done @include(if: $open) id ...n23_Details_todo @include(if: $include) } } fragment n23_Details_todo on Todo { __typename id text }',
      'query n23_InFragmentQuery($open: Boolean!) { todo { __typename id ...n23_Row_todo_6d130b6f } } fragment n23_Details_todo on Todo { __typename id text } fragment n23_Row_todo_6d130b6f on Todo { __typename done @include(if: $open) id ...n23_Details_todo @include(if: $open) }',
    ]);
    expect(notesOf('n23')).toEqual([
      '7:16 [own-query] "todo.done" is query data, and a query cannot depend on its own answer',
      '13:18 [own-query] "todo.done" is query data, and a query cannot depend on its own answer',
      '17:23 [own-query] "todo.done" is query data, and a query cannot depend on its own answer',
    ]);
  });

  /** The TACTIQL1343 warnings of a module: `line:column message`. */
  const wideKeys = (name: string) =>
    compiler
      .transform(module(name))!
      .diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1343')
      .map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.message}`);

  it('#11: a key that can name one field is that field: no warning, whatever it names', () => {
    expect(wideKeys('f11')).toEqual([]);
    expect(compiler.transform(module('f11'))!.operations[0]!.document.replace(/\s+/g, ' ').trim()).toBe(
      'query f11_AppQuery { todo { __typename author { __typename id name } id } }',
    );
  });

  it('#15: a helper reading by key (cell<T, K extends keyof T>) given a key that can name six fields warns at the call', () => {
    expect(wideKeys('f15')).toEqual([
      `6:10 "cell(todo, k)" can read 6 fields of Todo by "k" (done, id, priority, status, summary, text), so each is selected wherever this is read. ` +
        "Type the key as the names of the fields it reads (for example 'done' | 'id' | 'priority'), or read each field by name.",
    ]);
    // What is selected does not change.
    expect(compiler.transform(module('f15'))!.operations[0]!.document.replace(/\s+/g, ' ').trim()).toBe(
      'query f15_AppQuery { todo { __typename done id priority status summary text } }',
    );
    // Five fields, and a literal key: nothing to say.
    expect(wideKeys('n15')).toEqual([]);
  });

  it('the threshold, on a read written in place: a key that can name five scalar fields says nothing, six is TACTIQL1343', () => {
    expect(wideKeys('t1343')).toEqual([
      `11:22 "todo[k]" can read 6 fields of Todo by "k" (done, id, priority, status, summary, text), so each is selected wherever this is read. ` +
        "Type the key as the names of the fields it reads (for example 'done' | 'id' | 'priority'), or read each field by name.",
      expect.stringMatching(/^15:11 .* can read 6 fields of Todo by "k" \(done, id, priority, status, summary, text\)/),
    ]);
    // What is selected does not change: each field the key can name.
    const documents = Object.fromEntries(
      compiler
        .transform(module('t1343'))!
        .operations.map((operation) => [operation.name, operation.document.replace(/\s+/g, ' ').trim()]),
    );
    expect(documents).toEqual({
      t1343_FiveScalarsQuery: 'query t1343_FiveScalarsQuery { todo { __typename done id priority summary text } }',
      t1343_SixScalarsQuery: 'query t1343_SixScalarsQuery { todo { __typename done id priority status summary text } }',
      t1343_SixDestructuredQuery:
        'query t1343_SixDestructuredQuery { todo { __typename done id priority status summary text } }',
    });
  });
});
