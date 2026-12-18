import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BECAUSE_KINDS,
  BECAUSE_NOTES,
  becauseOfNote,
  Compiler,
  fieldModules,
  formatConditions,
  loadConfig,
  operationFields,
  readIndex,
  resolveConfig,
  why,
  whyFile,
  whyLine,
  type FieldRow,
  type LinkedOperation,
} from '../src/index.ts';
import type { BackendName } from '../src/backend.ts';
import { compileLimit, MEASURES } from '../../../vitest.shared.ts';
import { countRequests } from '../bench/app.ts';
import { withinMeasure } from './measures.ts';

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, 'fixtures', 'app');
const examples = join(here, '..', '..', '..', 'examples');

function checkReasons(compiler: Compiler, operations: readonly LinkedOperation[]) {
  const index = readIndex(compiler);
  const empty: string[] = [];
  const kinds = new Set<string>();
  for (const operation of operations) {
    for (const row of operationFields(compiler, operation, index).rows) {
      if (!row.because.length) empty.push(`${operation.name} ${row.path}`);
      for (const entry of row.because) {
        kinds.add(entry.kind);
        // A null check or type narrowing on the object itself never guards a field.
        if ('ignoredGuard' in entry && entry.ignoredGuard) expect(entry.ignoredGuard.text).not.toMatch(/__typename/);
      }
    }
  }
  expect(empty).toEqual([]);
  return kinds;
}

describe('every kind of because is one the sources add', () => {
  // Every note linking and analysis put on a field they add (`note: ...` of a field node, and
  // `add(..., note)` of `forTheCache`), as written in the compiler's sources, has a kind.
  const src = join(here, '..', 'src');
  const written = readdirSync(src)
    .filter((file) => file.endsWith('.ts'))
    .flatMap((file) => {
      const text = readFileSync(join(src, file), 'utf8');
      const found = [
        ...[...text.matchAll(/cond: null, note: (['`])(.*?)\1/g)].map((match) => match[2]!),
        ...[...text.matchAll(/\bnote = `(first page[^`]*)`/g)].map((match) => match[1]!),
        ...[...text.matchAll(/\bnote: `(own key of the site at [^`]*)`/g)].map((match) => match[1]!),
        ...(file === 'operation-link.ts' ? [...text.matchAll(/\badd\([^;]*?, '([^']+)'\);/g)].map((match) => match[1]!) : []),
      ];
      return found.map((note) => note.replace(/\$\{[^}]+\}/g, 'Name'));
    });

  it('finds the notes in the sources', () => {
    expect([...new Set(written)].sort()).toEqual([
      'first page of Name',
      'for other queries',
      'how Name finds its entity',
      'in an optimistic value',
      'own key of the site at Name',
      'selected for Name',
      'selected for the cache',
    ]);
  });

  it('maps each note to a kind of BECAUSE_KINDS, and each pattern of BECAUSE_NOTES to a note', () => {
    for (const note of written) expect(BECAUSE_KINDS).toContain(becauseOfNote(note).kind);
    for (const { note } of BECAUSE_NOTES) expect(written.some((each) => note.test(each))).toBe(true);
    expect(() => becauseOfNote('a note nobody gave a kind')).toThrow(/add it to BECAUSE_NOTES/);
    // A subscription's insert: the list its events go into, as written.
    expect(becauseOfNote('selected for query.todos({ limit: 1361 })')).toEqual({ kind: 'optimistic', list: 'query.todos({ limit: 1361 })' });
    expect(becauseOfNote('selected for the cache')).toEqual({ kind: 'cache' });
  });
});

describe.each<BackendName>(['typescript', 'tsrs'])('why each field is fetched, on %s', (backend) => {
  let compiler: Compiler;
  let operations: readonly LinkedOperation[];
  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root: app, schema: 'schema.graphql', backend }));
    operations = compiler.check().operations;
  }, compileLimit(30));
  afterAll(() => compiler.close());

  const fields = (name: string) => {
    const operation = operations.find((each) => each.name === name)!;
    return operationFields(compiler, operation, readIndex(compiler, fieldModules([operation])));
  };

  it('gives every field of every operation of the fixture app a reason, of every kind', () => {
    const kinds = checkReasons(compiler, operations);
    expect([...kinds].sort()).toEqual([...BECAUSE_KINDS].sort());
  }, compileLimit(30));

  it('gives every field of every operation of the soundness fixtures a reason, and names no null test as a guard', async () => {
    const own = await Compiler.create(resolveConfig({ root: join(app, '..', 'soundness'), schema: 'schema.graphql', backend }));
    const counted = countRequests(own);
    try {
      checkReasons(own, own.check().operations);
      withinMeasure('fieldsSoundness', counted);
    } finally {
      own.close();
    }
  }, compileLimit(MEASURES.fieldsSoundness.cpu));

  it('joins why --brief rows on operation, path and when', () => {
    for (const name of ['conditions.tsx', 'TodoItem.tsx', 'variables.ts', 'policy.tsx', 'ArgEdge.tsx']) {
      const file = join(app, 'src', name);
      let joined = 0;
      for (const result of whyFile(compiler, file) ?? []) {
        if (result.kind !== 'read') continue;
        for (const inclusion of result.operations) {
          const path = inclusion.path.join('.'); // as `why --brief` rows have it
          const rows = fields(inclusion.operation.name).rows.filter((row) => row.path === path);
          const when = formatConditions(inclusion.conditions) || undefined;
          const row = rows.find((each) => each.because.some((entry) => 'file' in entry && entry.file === file && entry.line === result.line && entry.column === result.column));
          expect(row, `${name}:${result.line}:${result.column} in ${inclusion.operation.name} at ${path}`).toBeDefined();
          expect(row!.when).toBe(when);
          joined++;
        }
      }
      expect(joined).toBeGreaterThan(0);
    }
  });

  it('says when a field is fetched, as why --brief says it', () => {
    const rows = fields('conditions_ConditionalQuery').rows;
    const at = (path: string) => rows.find((row) => row.path === path)!;
    expect(at('todos_63f06fd0.author.name').when).toBe('($showAuthor) or ($details)');
    expect(at('todos_63f06fd0.done').when).toBe('($not_details) or ($details)');
    expect(at('todos_63f06fd0.text').when).toBeUndefined();
  });

  it('gives a read handed whole to a structural type once, at its name', () => {
    // `summary(q.todos({ limit: 2 }))` in sinks.tsx: the value handed to `summary` starts where the read does.
    const row = fields('sinks_NestedQuery').rows.find((each) => /^todos_\w+$/.test(each.path))!;
    expect(row.because.filter((entry) => entry.kind === 'read').map((entry) => 'line' in entry && `${entry.line}:${entry.column} ${entry.text}`)).toEqual(['27:21 q.todos']);
    expect(whyLine(compiler, join(app, 'src', 'sinks.tsx'), 27)!.map((result) => `${result.column} ${result.kind} ${result.read?.text}`)).toEqual([
      '21 read q.todos',
      '72 read todo.author',
    ]);
  });

  it('names no operation whose document leaves the field out, as a constant fragment argument folds it away', () => {
    // `{compact ? null : todo.done}` in ArgItem.tsx: ArgList renders `<ArgItem ... compact />`, so ArgListQuery spreads
    // the fragment without `done`; ArgRows passes no `compact` and fetches it.
    const operations = (name: string, line: number, column: number) =>
      [...new Set(why(compiler, join(app, 'src', name), line, column)!.operations.map((inclusion) => `${inclusion.operation.name} ${inclusion.path.join('.')}`))];
    const done = operations('ArgItem.tsx', 20, 30);
    expect(done).toContainEqual(expect.stringMatching(/^ArgList_ArgRowsQuery todos\.done$/));
    expect(done.filter((entry) => entry.startsWith('ArgListQuery '))).toEqual([]);
    // Two roots of different types in one tuple: `todo?.text` is fetched under the list, not under `viewer`.
    expect(operations('definitions/returned.ts', 14, 17)).toEqual([expect.stringMatching(/^definitions_returned_pairQuery todos_\w+\.text$/)]);
  });

  it('names a guard the query could not keep, with why, unless another read needs the field anyway', () => {
    const guarded = (row: FieldRow | undefined) => row?.because.flatMap((entry) => ('ignoredGuard' in entry && entry.ignoredGuard ? [entry.ignoredGuard] : []));
    // `show && todo.text`: local state the fragment cannot have as an argument.
    const local = fields('ArgEdge_EdgeQuery');
    expect(guarded(local.rows.find((row) => row.path === 'todo_8d3818bc.text'))).toEqual([
      { text: 'show', file: join(app, 'src', 'ArgEdge.tsx'), line: 6, column: 17, why: 'local state' },
    ]);
    expect(local.ignoredGuards).toBe(1);
    // `isTokenValid() && query.viewer?.name`: a call, so the query is sent whatever it returns.
    const call = fields('policy_UndecidedQuery').rows.find((row) => row.path === 'viewer');
    expect(guarded(call)).toEqual([{ text: 'isTokenValid()', file: join(app, 'src', 'policy.tsx'), line: 36, column: 10, why: 'a call' }]);
  }, compileLimit(30));

  /** The guards reported on an operation's fields, `text @line: why` by path, and how many fields have one. */
  const ignored = (name: string) => {
    const result = fields(name);
    const rows: Record<string, string[]> = {};
    for (const row of result.rows) {
      for (const entry of row.because) {
        if ('ignoredGuard' in entry && entry.ignoredGuard) (rows[row.path] ??= []).push(`${entry.ignoredGuard.text} @${entry.ignoredGuard.line}: ${entry.ignoredGuard.why}`);
      }
    }
    return { count: result.ignoredGuards, rows };
  };

  it('names a guard written in a nested function, where the read is followed: a handler, around one, a computed, a helper', () => {
    // The guard runs in the handler, after the query started: `name` is fetched whatever `enabled` is.
    expect(ignored('fields_nested_InHandlerQuery')).toEqual({ count: 1, rows: { 'viewer.name': ['enabled @34: in onClick'] } });
    expect(ignored('conditions_DeferredQuery').rows).toEqual({ 'viewer.name': ['props.enabled @21: in onClick()'] });
    // The guard is around the handler: when the query starts, the read is not under it.
    expect(ignored('fields_nested_AroundHandlerQuery')).toEqual({ count: 1, rows: { 'todos_63f06fd0.done': ['enabled @40: the read is in onClick'] } });
    expect(ignored('fields_computed_InComputedQuery')).toEqual({ count: 1, rows: { 'todo_ddac779b.text': ['Date.now() > 0 @7: in the function passed to useComputed()'] } });
    // In a helper, at the helper's line: a call no query can make, and a parameter that is a fragment argument (kept).
    expect(ignored('fields_nested_InHelperCallQuery')).toEqual({ count: 1, rows: { 'todo_6eb47651.tags': ['new Date().getDay() === 0 @24: a call'] } });
    expect(ignored('fields_nested_InHelperKeptQuery')).toEqual({ count: 0, rows: {} });
    expect(fields('fields_nested_InHelperKeptQuery').rows.find((row) => row.field === 'note')!.when).toBe('$full');
    // An array callback runs while rendering: its guard on state becomes @include.
    expect(ignored('fields_nested_InCallbackQuery')).toEqual({ count: 0, rows: {} });
    expect(fields('fields_nested_InCallbackQuery').rows.find((row) => row.field === 'text')!.when).toBe('$show');
  });

  it('never says a guard was ignored where the document keeps it: root fields under if, ?:, an early return, a rendered child', () => {
    for (const name of ['roots_IfFlagQuery', 'roots_TernaryQuery', 'roots_EarlyReturnQuery', 'roots_BothBranchesQuery', 'roots_ChildQuery']) {
      expect(ignored(name), name).toEqual({ count: 0, rows: {} });
    }
    const when = (name: string, path: string) => fields(name).rows.find((row) => row.path === path)!.when;
    expect(when('roots_IfFlagQuery', 'viewer')).toBe('$flag');
    expect(when('roots_EarlyReturnQuery', 'viewer')).toBe('$flag');
    expect(when('roots_TernaryQuery', 'viewer')).toBe('$flag');
    expect(when('roots_TernaryQuery', 'todos_e398fa63')).toBe('$not_flag');
    expect(when('roots_ChildQuery', 'viewer')).toBeUndefined();
    // A call cannot be decided where the query starts: reported, with the true reason.
    expect(ignored('roots_CalledQuery')).toEqual({ count: 2, rows: { viewer: ['Date.now() > 0 @39: a call'], 'viewer.name': ['Date.now() > 0 @39: a call'] } });
    // Read in both branches (`viewer`), or a key fetched anyway (`viewer.id`): nothing was dropped.
    expect(ignored('roots_BothCalledQuery')).toEqual({ count: 1, rows: { 'viewer.name': ['Date.now() > 0 @46: a call'] } });
  });

  it("never reports a feed's own next function as an ignored guard", () => {
    // `(page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null)`: the feed's bookkeeping.
    for (const name of ['Feed_feedPagesQuery', 'Feed_Board_donePagesQuery', 'pages_nested_UserTodos_feedPagesQuery', 'pages_nested_ProfileQuery']) {
      expect(ignored(name), name).toEqual({ count: 0, rows: {} });
    }
    const cursor = fields('Feed_feedPagesQuery').rows.find((row) => row.field === 'endCursor')!;
    expect(cursor.because).toEqual([expect.objectContaining({ kind: 'read', text: 'page.pageInfo.endCursor' })]);
  });

  it('comments the fields no read selected, by kind, in the printed document', () => {
    const { annotated } = fields('lists_Plain_saveTodoMutation');
    expect(annotated).toContain('  saveTodo(input: {id: $id, text: "a"}) {  # the call\n');
    expect(annotated).toContain('    todo {  # for the cache\n');
    expect(annotated).toContain('      tags  # for other queries\n');
    expect(annotated).not.toContain('__typename  #');
  });
});

describe.each<BackendName>(['typescript', 'tsrs'])('why each field of the examples is fetched, on %s', (backend) => {
  it.each(readdirSync(examples).filter((name) => readdirSync(join(examples, name)).includes('tactiql.config.ts')))('%s', async (name) => {
    const compiler = await Compiler.create({ ...(await loadConfig(join(examples, name))), backend });
    try {
      checkReasons(compiler, compiler.check().operations);
    } finally {
      compiler.close();
    }
  }, compileLimit(12));
});
