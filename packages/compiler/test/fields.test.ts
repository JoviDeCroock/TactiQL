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
  whyFile,
  type FieldRow,
  type ReadIndex,
} from '../src/index.ts';
import type { BackendName } from '../src/backend.ts';

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, 'fixtures', 'app');
const examples = join(here, '..', '..', '..', 'examples');

/** Rows of every operation of a project whose `because` is empty: none, or a way the compiler adds a field has no kind. */
function emptyRows(compiler: Compiler, index: ReadIndex): string[] {
  const empty: string[] = [];
  for (const operation of compiler.check().operations) {
    for (const row of operationFields(compiler, operation, index).rows) if (!row.because.length) empty.push(`${operation.name} ${row.path}`);
  }
  return empty;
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
        ...(file === 'link.ts' ? [...text.matchAll(/\badd\([^;]*?, '([^']+)'\);/g)].map((match) => match[1]!) : []),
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
      'selected for the cache',
    ]);
  });

  it('maps each note to a kind of BECAUSE_KINDS, and each pattern of BECAUSE_NOTES to a note', () => {
    for (const note of written) expect(BECAUSE_KINDS).toContain(becauseOfNote(note).kind);
    for (const { note } of BECAUSE_NOTES) expect(written.some((each) => note.test(each))).toBe(true);
    expect(() => becauseOfNote('a note nobody gave a kind')).toThrow(/add it to BECAUSE_NOTES/);
  });
});

describe.each<BackendName>(['typescript', 'tsrs'])('why each field is fetched, on %s', (backend) => {
  let compiler: Compiler;
  let index: ReadIndex;
  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root: app, schema: 'schema.graphql', backend }));
    index = readIndex(compiler);
  }, 300_000);
  afterAll(() => compiler.close());

  const fields = (name: string) => {
    const operation = compiler.check().operations.find((each) => each.name === name)!;
    return operationFields(compiler, operation, readIndex(compiler, fieldModules([operation])));
  };

  it('gives every field of every operation of the fixture app a reason, of every kind', () => {
    expect(emptyRows(compiler, index)).toEqual([]);
    const kinds = new Set<string>();
    for (const operation of compiler.check().operations) {
      for (const row of operationFields(compiler, operation, index).rows) for (const entry of row.because) kinds.add(entry.kind);
    }
    expect([...kinds].sort()).toEqual([...BECAUSE_KINDS].sort());
  }, 300_000);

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
    // A null test or narrowing of the read's own object is no guard: `{todo.author && todo.author.name}`.
    for (const operation of compiler.check().operations) {
      for (const row of operationFields(compiler, operation, index).rows) {
        for (const guard of guarded(row) ?? []) expect(guard.text).not.toMatch(/__typename/);
      }
    }
  }, 300_000);

  it('comments the fields no read selected, by kind, in the printed document', () => {
    const { annotated } = fields('lists_Plain_saveTodoMutation');
    expect(annotated).toContain('  saveTodo(input: {id: $id, text: "a"}) {  # the call\n');
    expect(annotated).toContain('    todo {  # for the cache\n');
    expect(annotated).toContain('      tags  # for other queries\n');
    expect(annotated).not.toContain('__typename  #');
  });
});

describe.each<BackendName>(['typescript', 'tsrs'])('why each field of the examples is fetched, on %s', (backend) => {
  it.each(readdirSync(examples).filter((name) => readdirSync(join(examples, name)).includes('nogql.config.ts')))('%s', async (name) => {
    const compiler = await Compiler.create({ ...(await loadConfig(join(examples, name))), backend });
    try {
      expect(emptyRows(compiler, readIndex(compiler))).toEqual([]);
    } finally {
      compiler.close();
    }
  }, 120_000);
});
