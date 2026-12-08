/**
 * Where the checker requests of a session edit go: the bench's app, a build session that
 * handed out every module, then one edit; prints the requests by method and by phase
 * (updating the program, finding the modules whose output may change, compiling them),
 * the modules compiled again and why each was a candidate, and the analyses re-run.
 *
 *   node packages/compiler/bench/profile.ts [--features 40] [--backend typescript|tsrs] [--edit utility|component|hook|global]
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { BuildSession, type BackendName, type Compiler } from '../src/index.ts';
import { generate } from './app.ts';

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

const EDITS: Record<string, { file: string; from: string; to: string }> = {
  utility: { file: join('f0', 'util0.ts'), from: 'slice(0, 80)', to: 'slice(0, 81)' },
  component: { file: join('f0', 'Item0.tsx'), from: '{format0(text)}', to: '{format0(text)} {todo.id}' },
  hook: { file: join('f0', 'use0.ts'), from: 'return startQuery().viewer;', to: 'return startQuery().viewer;\n  // edited' },
  global: { file: 'jsx.d.ts', from: '', to: '\n// edited\n' },
};

function counter(compiler: Compiler): Map<string, number> {
  const counts = new Map<string, number>();
  const transport = (compiler as unknown as { api: { client: { transport: Record<string, (...args: unknown[]) => unknown> } } }).api.client.transport;
  for (const name of ['requestSync', 'requestBinarySync']) {
    const send = transport[name]!.bind(transport);
    transport[name] = (method: unknown, payload: unknown) => {
      counts.set(String(method), (counts.get(String(method)) ?? 0) + 1);
      return send(method, payload);
    };
  }
  return counts;
}
const total = (counts: Map<string, number>) => [...counts.values()].reduce((sum, count) => sum + count, 0);

const root = mkdtempSync(join(tmpdir(), 'nogql-profile-'));
try {
  generate(root, features);
  const session = new BuildSession({ config: { root, schema: 'schema.graphql', backend, ...(values.own ? { mutationResults: 'own' as const } : {}) } });
  await session.start(root, { serve: true, production: false });
  const compiler = session.compiler!;
  const sources = compiler.sourceFiles();
  for (const file of sources) session.transform(file, readFileSync(file, 'utf8'));
  const counts = counter(compiler);

  // Why each handed module is a candidate, before the edit (what `affected` will find).
  const handed = (session as unknown as { handed: Map<string, { depends: { files: readonly string[]; importersOf: readonly string[]; anything: boolean } }> }).handed;
  const edit = EDITS[values.edit!]!;
  const path = join(root, 'src', edit.file);
  const reasons = { files: 0, anything: 0, importers: 0 };
  const reached = compiler.reachedFrom([path]);
  for (const [, last] of handed) {
    if (last.depends.files.includes(path)) reasons.files++;
    else if (last.depends.anything) reasons.anything++;
    else if (last.depends.importersOf.some((file) => reached.has(file))) reasons.importers++;
  }
  counts.clear();

  const original = readFileSync(path, 'utf8');
  writeFileSync(path, edit.from ? original.replace(edit.from, edit.to) : original + edit.to);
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
  for (const file of [path, ...affected]) if (sources.includes(file)) session.transform(file, readFileSync(file, 'utf8'));
  const all = total(counts);

  console.log(`${features * 5} modules, ${backend}, edit of a ${values.edit}: ${all} checker requests`);
  console.log(`  updating the program:            ${updateRequests}`);
  console.log(`  finding what changes (changed):  ${afterChanged - updateRequests}  (${analysedByChanged} modules analysed)`);
  console.log(`  compiling the edited module:     ${all - afterChanged}`);
  console.log(`  candidates: ${reasons.files} list the file, ${reasons.anything} computed from the whole project, ${reasons.importers} searched importers it reaches; ${handed.size} handed out`);
  console.log(`  reported changed: ${affected.length}`);
  for (const [method, count] of [...counts].sort((a, b) => b[1] - a[1]).slice(0, 10)) console.log(`    ${method.padEnd(32)} ${count}`);
  writeFileSync(path, original);
  session.close();
} finally {
  rmSync(root, { recursive: true, force: true });
}
