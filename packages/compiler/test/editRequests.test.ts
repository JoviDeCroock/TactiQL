/**
 * The checker requests of an edit: after a warm check, one `update` and the check after it, for an edit that leaves the
 * module's declarations as they are (a body) and one that changes them (an export added), on the todos example, the
 * fixture app and the soundness fixture. Each count is held to its record here (at most 1.5 times, as `MEASURES`
 * does): a count is the same on every machine and under any load. With nothing kept across an edit, an edit asks
 * about as much as a cold check: each row also says what share of a cold check it made, which keeping lowers.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileLimit, MEASURES } from '../../../vitest.shared.ts';
import { countRequests } from '../bench/app.ts';
import { Compiler, loadConfig, resolveConfig, type BackendName, type ResolvedConfig } from '../src/index.ts';
import { withinMeasure } from './measures.ts';

const repository = join(import.meta.dirname, '..', '..', '..');
const fixtures = join(import.meta.dirname, 'fixtures');

interface Row {
  readonly project: string;
  readonly config: () => Promise<ResolvedConfig>;
  readonly module: string;
  /** The body edit: a replacement that leaves every declaration of the module as it is. */
  readonly body: readonly [string, string];
  readonly backends: readonly BackendName[];
  /** The recorded requests of a cold check, the body edit and the declaration edit (update and check). */
  readonly requests: { readonly cold: number; readonly body: number; readonly declaration: number };
}

const ROWS: readonly Row[] = [
  {
    project: 'todos',
    config: () => loadConfig(join(repository, 'examples', 'todos')),
    module: 'src/TodoItem.tsx',
    body: ["' (yours)'", "' (mine)'"],
    backends: ['typescript', 'tsrs'],
    requests: { cold: 4457, body: 4102, declaration: 4102 },
  },
  {
    project: 'the fixture app',
    config: async () => resolveConfig({ root: realpathSync(join(fixtures, 'app')), schema: 'schema.graphql' }),
    module: 'src/TodoItem.tsx',
    body: ["{done ? '✓' : ' '}", "{done ? '✔' : ' '}"],
    backends: ['typescript'],
    requests: { cold: 26_667, body: 25_321, declaration: 25_321 },
  },
];

const SOUNDNESS: Row = {
  project: 'the soundness fixture',
  config: async () => resolveConfig({ root: realpathSync(join(fixtures, 'soundness')), schema: 'schema.graphql' }),
  module: 'src/soundness/returnedFnMakers.ts',
  body: ['(todo: Todo) => String(todo.done)', '(todo: Todo) => String(!todo.done)'],
  backends: ['typescript'],
  requests: { cold: 96_537, body: 93_728, declaration: 93_728 },
};

const total = (counts: ReadonlyMap<string, number>) => [...counts.values()].reduce((sum, count) => sum + count, 0);

/** The requests of a cold check, then of each edit with the check after it; every request the compiler made, counted. */
async function requestsOf(row: Row, backend: BackendName) {
  const config = { ...(await row.config()), backend };
  const compiler = await Compiler.create(config);
  const counted = countRequests(compiler);
  try {
    compiler.check();
    const made: Record<string, number> = { cold: total(counted) };
    const file = join(config.root, row.module);
    const text = readFileSync(file, 'utf8');
    expect(text).toContain(row.body[0]);
    // The second edit is made on top of the first: undoing one costs a whole check that nothing reads.
    const body = text.replace(row.body[0], row.body[1]);
    const edits = { body, declaration: `${body}\nexport const extraDeclaration = 1;\n` };
    for (const [kind, edited] of Object.entries(edits)) {
      const before = total(counted);
      compiler.update({ overlay: { [file]: edited } });
      compiler.check();
      made[kind] = total(counted) - before;
      // The edit is the kind it is named: the body edit leaves the declarations alone, the other changes them.
      expect(compiler.lastEdit()?.declarations.length, kind).toBe(kind === 'body' ? 0 : 1);
    }
    const share = (kind: string) =>
      `${kind}: ${made[kind]} requests, ${Math.round((100 * made[kind]!) / made.cold!)}% of a cold check`;
    for (const kind of ['cold', 'body', 'declaration'] as const) {
      expect(
        made[kind],
        `${share(kind)}; recorded ${row.requests[kind]}: record it again when it goes up for a reason`,
      ).toBeLessThanOrEqual(Math.ceil(row.requests[kind] * 1.5));
    }
    return counted;
  } finally {
    compiler.close();
  }
}

describe.each(ROWS)('the requests of an edit in $project', (row) => {
  it.each(row.backends)(
    'on %s: a body edit and a declaration edit, each with the check after it',
    async (backend) => {
      await requestsOf(row, backend);
    },
    compileLimit(40),
  ); // the fixture app's; the todos example's is 6
});

describe('the requests of an edit in the soundness fixture', () => {
  it(
    'on typescript: a body edit and a declaration edit, each with the check after it',
    async () => {
      withinMeasure('editRequestsSoundness', await requestsOf(SOUNDNESS, 'typescript'));
    },
    compileLimit(MEASURES.editRequestsSoundness.cpu),
  );
});
