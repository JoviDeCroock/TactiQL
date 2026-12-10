/**
 * A guard the compiler drops is said everywhere it could be asked (fixtures/guards: one
 * component per way to write a guard). A guard a query cannot compute where it starts is
 * not an `@include`: what it guards is fetched whatever it says. `print --fields` names it on
 * every field (`ignoredGuard`), `why` on the read and on the guard itself.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Compiler, fieldModules, guardedFields, operationFields, readIndex, resolveConfig, why, type FieldRow } from '../src/index.ts';
import type { BackendName } from '../src/backend.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'guards');
const rows = join(root, 'src', 'guards', 'rows.tsx');
const details = join(root, 'src', 'guards', 'Details.tsx');

describe.each<BackendName>(['typescript', 'tsrs'])('a dropped guard, on %s', (backend) => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
  }, 300_000);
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
        out[row.path] = `${guard.text} @${guard.line} (${guard.why})${guard.site ? ` around ${guard.site.text}` : ''}${guard.passed ? ` given ${guard.passed.text} @${guard.passed.line}` : ''}${guard.list ? `, every item of ${guard.list}` : ''}`;
      }
    }
    return out;
  };
  const when = (name: string) => Object.fromEntries(fields(name).rows.filter((row) => row.when).map((row) => [row.path, row.when]));

  it('keeps a prop, or state declared before startQuery(), as @include: nothing to say', () => {
    for (const name of ['PropBefore', 'StateBefore', 'ArgFromProp']) {
      expect(ignored(name), name).toEqual({});
      expect(when(name)['todo_58c353e4.comments_253c1bf9'], name).toBe('$open');
    }
  });

  it('names state declared after startQuery() on every field of the fragment it guards, with the line', () => {
    expect(ignored('StateAfter')).toEqual({
      'todo_58c353e4.comments_253c1bf9': 'open @26 (declared at line 24, after startQuery()) around <Details todo={todo} />',
      'todo_58c353e4.comments_253c1bf9.body': 'open @26 (declared at line 24, after startQuery()) around <Details todo={todo} />',
      'todo_58c353e4.text': 'open @26 (declared at line 24, after startQuery()) around <Details todo={todo} />',
    });
  });

  it('names a call, query data and a comparison with query data, for every item of the list', () => {
    expect(ignored('Called')['todos_eae30699.text']).toBe('isAdmin() @35 (a call) around <Details todo={todo} />, every item of todos');
    // `if (todo.done) return <li><Details todo={todo} /></li>`: the other branch reads `text` too.
    expect(ignored('OfData')).toEqual({
      'todos_eae30699.comments_253c1bf9': 'todo.done @47 (query data) around <Details todo={todo} />, every item of todos',
      'todos_eae30699.comments_253c1bf9.body': 'todo.done @47 (query data) around <Details todo={todo} />, every item of todos',
    });
    expect(ignored('Selected')['todos_eae30699.text']).toBe('selected === todo.id @61 (query data) around <Details todo={todo} />, every item of todos');
  });

  it("names a fragment's prop given query data, at the fragment's guard, with what its caller passes", () => {
    expect(ignored('ArgFromData')['todos_eae30699.comments_253c1bf9']).toBe(
      'detailed @15 (query data) around <Details todo={todo} /> given todo.done @80, every item of todos',
    );
  });

  it("names a fragment's own state, around the spread it guards", () => {
    expect(ignored('FragmentState')['todo_58c353e4.text']).toBe('open @21 (local state) around <Details todo={todo} />');
  });

  it('names a guard around a function given the data, and a list read under one', () => {
    expect(ignored('HookAndFunction')).toEqual({
      'todos_eae30699.tags': 'todo.done @99 (query data) around summary(todo), every item of todos',
      'todos_eae30699.text': 'todo.done @99 (query data) around summary(todo), every item of todos',
    });
    // The list is under the guard: not "every item of comments".
    expect(ignored('ListUnderState')['todo_58c353e4.comments_6b375b7f.body']).toBe('open @110 (declared at line 108, after startQuery())');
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
    const dropped = Object.fromEntries(result.operations.map((inclusion) => [
      inclusion.operation.name,
      (inclusion.dropped ?? []).map((guard) => `${guard.text} (${guard.why})${guard.list ? ` every ${guard.list}` : ''}`),
    ]));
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

  it('says on the guard what it does not decide, also on the value passed for a fragment\'s guard', () => {
    const at = (file: string, line: number, column?: number) =>
      guardedFields(compiler, file, line, column).map((entry) => `${entry.operation}: ${entry.guard.text} (${entry.guard.why}): ${entry.fields.map((field) => field.path).join(', ')}`);
    expect(at(rows, 26, 25)).toEqual([
      'rows_StateAfterQuery: open (declared at line 24, after startQuery()): todo_58c353e4.text, todo_58c353e4.comments_253c1bf9, todo_58c353e4.comments_253c1bf9.body',
    ]);
    expect(at(rows, 47, 13)).toEqual(['rows_OfDataQuery: todo.done (query data): todos_eae30699.comments_253c1bf9, todos_eae30699.comments_253c1bf9.body']);
    // `detailed={todo.done}`: asked where it is passed, and where the fragment tests it.
    const passed = 'rows_ArgFromDataQuery: detailed (query data): todos_eae30699.text, todos_eae30699.comments_253c1bf9, todos_eae30699.comments_253c1bf9.body';
    expect(at(rows, 80)).toEqual([passed]);
    expect(at(details, 15, 22)).toEqual([passed]);
    // A guard every operation keeps: nothing.
    expect(at(rows, 10)).toEqual([]);
  });
});
