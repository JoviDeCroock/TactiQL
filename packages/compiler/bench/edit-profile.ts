/**
 * Where the checker requests of a session edit go: the bench's app, a build session that
 * handed out every module, then one edit; prints the requests by method and by phase
 * (updating the program, finding the modules whose output may change, compiling them),
 * the modules compiled again and why each was a candidate, and the analyses re-run.
 *
 *   node packages/compiler/bench/edit-profile.ts [--features 40] [--backend typescript|tsrs] [--edit utility|leaf|sharedField|hook|widely|global] [--own]
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { BuildSession, type BackendName } from '../src/index.ts';
import { applyEdit, countRequests, EDITS, generate } from './app.ts';

const { values } = parseArgs({
  options: {
    features: { type: 'string', default: '40' },
    backend: { type: 'string', default: 'typescript' },
    edit: { type: 'string', default: 'utility' },
    own: { type: 'boolean', default: false },
  },
});
const features = Number(values.features);
const backend = values.backend as BackendName;

const total = (counts: Map<string, number>) => [...counts.values()].reduce((sum, count) => sum + count, 0);

const root = mkdtempSync(join(tmpdir(), 'tactiql-profile-'));
try {
  generate(root, features);
  const session = new BuildSession({
    config: { root, schema: 'schema.graphql', backend, ...(values.own ? { mutationResults: 'own' as const } : {}) },
  });
  await session.start(root, { serve: true, production: false });
  const compiler = session.compiler!;
  const sources = compiler.sourceFiles();
  for (const file of sources) session.transform(file, readFileSync(file, 'utf8'));
  const counts = countRequests(compiler);

  // Why each handed module is a candidate, before the edit (what `affected` will find).
  const handed = (
    session as unknown as {
      handed: Map<string, { depends: { files: readonly string[]; importersOf: readonly string[]; anything: boolean } }>;
    }
  ).handed;
  const edit = EDITS[values.edit as keyof typeof EDITS];
  if (!edit) throw new Error(`--edit is one of ${Object.keys(EDITS).join(', ')}`);
  const path = join(root, 'src', edit.file);
  const reasons = { files: 0, anything: 0, importers: 0 };
  const reached = compiler.reachedFrom([path]);
  for (const [, last] of handed) {
    if (last.depends.files.includes(path)) reasons.files++;
    else if (last.depends.anything) reasons.anything++;
    else if (last.depends.importersOf.some((file) => reached.has(file))) reasons.importers++;
  }
  counts.clear();

  const undo = applyEdit(root, edit);
  // Phase 1: the program is updated.
  const update = compiler.update.bind(compiler);
  let updateRequests = 0;
  compiler.update = (options) => {
    const before = total(counts);
    update(options);
    updateRequests += total(counts) - before;
  };
  const affected = session.changed([{ file: path, event: 'update' }]);
  const afterChanged = total(counts);
  const analysed = (compiler as unknown as { analyses: Map<string, unknown> }).analyses;
  const analysedByChanged = new Set([...analysed].filter(([, analysis]) => analysis).map(([file]) => file)).size;
  for (const file of [path, ...affected])
    if (sources.includes(file)) session.transform(file, readFileSync(file, 'utf8'));
  const all = total(counts);

  console.log(`${features * 5} modules, ${backend}, edit of a ${values.edit}: ${all} checker requests`);
  console.log(`  updating the program:            ${updateRequests}`);
  console.log(
    `  finding what changes (changed):  ${afterChanged - updateRequests}  (${analysedByChanged} modules analysed)`,
  );
  console.log(`  compiling the edited module:     ${all - afterChanged}`);
  console.log(
    `  candidates: ${reasons.files} list the file, ${reasons.anything} computed from the whole project, ${reasons.importers} searched importers it reaches; ${handed.size} handed out`,
  );
  console.log(`  reported changed: ${affected.length}`);
  for (const [method, count] of [...counts].sort((a, b) => b[1] - a[1]).slice(0, 10))
    console.log(`    ${method.padEnd(32)} ${count}`);
  undo();
  session.close();
} finally {
  rmSync(root, { recursive: true, force: true });
}
