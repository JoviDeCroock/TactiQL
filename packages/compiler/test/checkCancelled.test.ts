// A check cancelled part way (`CheckOptions.cancelled`, as the language server cancels a check a
// keystroke made stale) stops at the next module it would analyse, reports nothing, and leaves the
// compiler usable: the next check gives what a compiler started on the same texts gives. On the todos
// example, after an edit: cancelled after the first analysis, the check stops between two modules of
// its own list and keeps that analysis; cancelled later, it stops inside the first link and drops
// everything derived from the checker.
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { ModuleAnalysis } from '../src/analysis/module/module-analysis.ts';
import { CheckCancelled, Compiler, resolveConfig, type BackendName, type CheckResult } from '../src/index.ts';

const example = realpathSync(join(import.meta.dirname, '../../../examples/todos'));
const item = join(example, 'src', 'TodoItem.tsx');
const ITEM = readFileSync(item, 'utf8');
const EDITED = ITEM.replace('user.avatar({ size: 24 })', 'user.avatar');

/** What a check reports, comparable between compilers. */
const reported = (compiler: Compiler, result: CheckResult) => ({
  diagnostics: result.diagnostics.map((each) => `${each.code} ${each.file}:${each.start} ${each.message}`).sort(),
  notes: compiler
    .checkedNotes(result)
    .map((each) => `${each.code} ${each.file}:${each.start}`)
    .sort(),
  operations: result.operations.map((operation) => `${operation.name} ${operation.sent}`).sort(),
});

/** Counts the modules' analyses that run from now on (one made again after an update counts again). */
const analyses = (() => {
  const prototype = ModuleAnalysis.prototype as unknown as { run(this: { ran: boolean }): unknown };
  const run = prototype.run;
  let count = 0;
  prototype.run = function (this: { ran: boolean }) {
    if (!this.ran) count++;
    return run.call(this);
  };
  afterAll(() => {
    prototype.run = run;
  });
  return {
    reset: () => (count = 0),
    get count() {
      return count;
    },
  };
})();

// Both backends: whether the next check equals a fresh compiler's is the checker's answer after an update.
describe.each<BackendName>(['typescript', 'tsrs'])('a check cancelled part way, on %s', (backend) => {
  const config = resolveConfig(
    { schema: 'schema.graphql', output: 'src/graphql.ts', persisted: true, backend },
    example,
  );
  let compiler: Compiler;
  let expected: ReturnType<typeof reported>;
  /** The analyses a whole check runs after the edit. */
  let whole: number;
  /** The edit again (from the text before it): the compiler drops its analyses, as after a keystroke. */
  const edit = () => {
    compiler.update({ overlay: { [item]: ITEM } });
    compiler.update({ overlay: { [item]: EDITED } });
  };

  beforeAll(async () => {
    const fresh = await Compiler.create(config, undefined, { writes: false });
    fresh.update({ overlay: { [item]: EDITED } });
    expected = reported(fresh, fresh.check());
    fresh.close();
    compiler = await Compiler.create(config, undefined, { writes: false });
    compiler.check();
    edit();
    analyses.reset();
    compiler.check();
    whole = analyses.count;
  }, compileLimit(6));
  afterAll(() => compiler?.close());

  it.each([
    { after: 1, where: 'between two modules of its list', kept: 1 },
    { after: 2, where: 'inside a link', kept: 0 },
    { after: 12, where: 'deep inside a link', kept: 0 },
  ])(
    "stops after $after analyses ($where), reports nothing, and the next check is a fresh compiler's",
    { timeout: compileLimit(4) },
    ({ after, kept }) => {
      expect(whole).toBeGreaterThan(12);
      edit();
      analyses.reset();
      expect(() => compiler.check(undefined, { cancelled: () => analyses.count >= after })).toThrow(CheckCancelled);
      expect(analyses.count).toBeGreaterThanOrEqual(after);
      expect(analyses.count).toBeLessThanOrEqual(after + 1);
      // What it finished between two modules is kept; inside a link nothing is.
      analyses.reset();
      expect(reported(compiler, compiler.check())).toEqual(expected);
      expect(analyses.count).toBe(whole - kept);
    },
  );

  it("stops while it makes the notes, and the next notes are a fresh compiler's", { timeout: compileLimit(4) }, () => {
    edit();
    const result = compiler.check();
    let asked = 0;
    expect(() => compiler.checkedNotes(result, undefined, { cancelled: () => ++asked > 1 })).toThrow(CheckCancelled);
    expect(reported(compiler, compiler.check())).toEqual(expected);
  });
});
