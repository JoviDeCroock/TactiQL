/**
 * Compiler benchmark: generates an app of `--features` features (five modules each: a
 * page with a query and a mutation, a list item and an author component with
 * fragments, a module of hooks, and plain utility code that never touches the
 * schema; see `app.ts`) and measures a cold `check()` and an edit-and-recompile cycle, of the compiler
 * and of a build session (what the bundler plugins run: after an edit, the modules whose
 * output changes are found and compiled again).
 *
 *   node packages/compiler/bench/compile.ts [--features 100] [--runs 3] [--backend typescript|tsrs] [--json]
 *
 * Besides time, it counts the requests sent to the checker process. Each is a
 * synchronous round trip, so the count is the number to watch: it does not depend on
 * how busy the machine is.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { BuildSession, Compiler, resolveConfig, type BackendName } from '../src/index.ts';
import { countRequests, EDITS, generate, measureEdit, type EditCost } from './app.ts';

const { values } = parseArgs({
  options: {
    features: { type: 'string', default: '100' },
    runs: { type: 'string', default: '3' },
    backend: { type: 'string', default: 'typescript' },
    json: { type: 'boolean', default: false },
  },
});
const features = Number(values.features);
const runs = Number(values.runs);
const backend = values.backend as BackendName;

const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-bench-')));
const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1]!;
try {
  generate(root, features);
  const config = resolveConfig({ root, schema: 'schema.graphql', backend });
  const cold: number[] = [];
  const edit: number[] = [];
  let requests = new Map<string, number>();
  let operations = 0;
  for (let run = 0; run < runs; run++) {
    const compiler = await Compiler.create(config);
    try {
      const counts = countRequests(compiler);
      let start = performance.now();
      const result = compiler.check();
      cold.push(performance.now() - start);
      operations = result.operations.length;
      if (result.diagnostics.length)
        throw new Error(`the generated app has diagnostics: ${result.diagnostics[0]!.message}`);
      requests = new Map(counts);

      // An edit of a leaf component, as a dev server sees it: the module and the page
      // that spreads its fragment are compiled again.
      const item = join(root, 'src', 'f0', 'Item0.tsx');
      const original = readFileSync(item, 'utf8');
      writeFileSync(item, original.replace('{format0(text)}', '{format0(text)} {todo.id}'));
      start = performance.now();
      compiler.update({ changed: [item] });
      compiler.transform(item);
      compiler.transform(join(root, 'src', 'f0', 'Page0.tsx'));
      edit.push(performance.now() - start);
      writeFileSync(item, original);
    } finally {
      compiler.close();
    }
  }

  // Edits through a build session that handed out every module, as a dev server that
  // loaded the whole app: `changed` finds the modules whose output changes, and the edited
  // module and those are compiled again (see `EDITS`).
  const sessionEdits = Object.fromEntries(Object.keys(EDITS).map((name) => [name, [] as EditCost[]]));
  const sessionMs = Object.fromEntries(Object.keys(EDITS).map((name) => [name, [] as number[]]));
  for (let run = 0; run < runs; run++) {
    const session = new BuildSession({ config: { root, schema: 'schema.graphql', backend } });
    await session.start(root, { serve: true, production: false });
    try {
      for (const file of session.compiler!.sourceFiles()) session.transform(file, readFileSync(file, 'utf8'));
      const counts = countRequests(session.compiler!);
      for (const [name, edit] of Object.entries(EDITS)) {
        const start = performance.now();
        sessionEdits[name]!.push(measureEdit(session, root, edit, counts));
        sessionMs[name]!.push(performance.now() - start);
      }
    } finally {
      session.close();
    }
  }

  const total = [...requests.values()].reduce((sum, count) => sum + count, 0);
  const report = {
    backend,
    modules: features * 5,
    operations,
    coldCheckMs: { min: Math.round(Math.min(...cold)), median: Math.round(median(cold)) },
    editMs: { min: Math.round(Math.min(...edit)), median: Math.round(median(edit)) },
    sessionEdits: Object.fromEntries(
      Object.entries(sessionEdits).map(([name, costs]) => [
        name,
        {
          requests: median(costs.map((cost) => cost.requests)),
          cpuSeconds: Number(median(costs.map((cost) => cost.cpu)).toFixed(2)),
          checkerCpuSeconds: costs.every((cost) => cost.checkerCpu !== undefined)
            ? Number(median(costs.map((cost) => cost.checkerCpu!)).toFixed(2))
            : undefined,
          affected: costs[0]!.affected.length,
          ms: Math.round(median(sessionMs[name]!)),
        },
      ]),
    ),
    checkerRequests: total,
    requestsByMethod: Object.fromEntries([...requests].sort((a, b) => b[1] - a[1])),
  };
  if (values.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    console.log(`${report.modules} modules, ${operations} operations, ${backend}, ${runs} run(s)`);
    console.log(`cold check   min ${report.coldCheckMs.min}ms  median ${report.coldCheckMs.median}ms`);
    console.log(`edit cycle   min ${report.editMs.min}ms  median ${report.editMs.median}ms`);
    for (const [name, cost] of Object.entries(report.sessionEdits)) {
      console.log(
        `session edit: ${name.padEnd(11)} ${String(cost.requests).padStart(6)} checker requests  cpu ${cost.cpuSeconds}s + checker ${cost.checkerCpuSeconds ?? '?'}s  median ${cost.ms}ms  (${cost.affected} other module(s) reported)`,
      );
    }
    console.log(`checker requests in a cold check: ${total} (${(total / report.modules).toFixed(1)} per module)`);
    for (const [method, count] of [...requests].sort((a, b) => b[1] - a[1]).slice(0, 8))
      console.log(`  ${method.padEnd(32)} ${count}`);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
