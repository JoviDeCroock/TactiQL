/**
 * What a save costs a dev server, with and without the operations snapshot: the app of
 * `compile.ts` (`--features` features of five modules), every module handed out as a dev
 * server that loaded the whole app has them; then, per edit, the work from the save to idle:
 * `changed()` and the transform of the edited module and of each one it affects (what the
 * plugins run on a hot update), and, with the snapshot, `writeSnapshot()` (what the plugins
 * run once saves settle). The edits: a component that reads one more field (a document
 * changes), a utility module the feature imports (no document changes, no dependents), and a
 * component moved down a line (a blank line added above its reads: nothing in the snapshot
 * changes).
 *
 *   node packages/compiler/bench/dev.ts [--features 16,64] [--backend typescript,tsrs] [--runs 3] [--json]
 *
 * Time is wall clock on this machine: compare runs made under the same load. `recompiled`
 * is how many other modules the edit compiled again; `wrote` whether the snapshot was written.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { BuildSession, type BackendName } from '../src/index.ts';
import { generate } from './app.ts';

const { values } = parseArgs({
  options: {
    features: { type: 'string', default: '16,64' },
    backend: { type: 'string', default: 'typescript,tsrs' },
    runs: { type: 'string', default: '3' },
    json: { type: 'boolean', default: false },
  },
});
const runs = Number(values.runs);
const median = (list: number[]) => [...list].sort((a, b) => a - b)[list.length >> 1]!;

const EDITS = {
  field: { file: join('f0', 'Item0.tsx'), from: '{format0(text)}', to: '{format0(text)} {todo.note()}' },
  utility: { file: join('f0', 'util0.ts'), from: 'slice(0, 80)', to: 'slice(0, 81)' },
  moved: { file: join('f0', 'Item0.tsx'), from: 'export function Item0', to: '\nexport function Item0' },
};

interface Row {
  modules: number;
  backend: BackendName;
  edit: string;
  snapshot: boolean;
  /** `changed()` and the transforms. */
  saveMs: number;
  /** `writeSnapshot()`. */
  snapshotMs: number;
  totalMs: number;
  recompiled: number;
  wrote: boolean;
}

const rows: Row[] = [];
for (const features of values.features.split(',').map(Number)) {
  for (const backend of values.backend.split(',') as BackendName[]) {
    // Bundlers name modules by their real path (macOS's temporary directory is behind a link).
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'nogql-dev-bench-')));
    try {
      generate(root, features);
      for (const snapshot of [false, true]) {
        const samples = new Map<string, { save: number[]; snap: number[]; recompiled: number; wrote: boolean }>();
        for (let run = 0; run < runs; run++) {
          rmSync(join(root, 'nogql.operations.graphql'), { force: true });
          const session = new BuildSession({ config: { root, schema: 'schema.graphql', backend, snapshot } });
          await session.start(root, { serve: true, production: false });
          try {
            const sources = session.compiler!.sourceFiles();
            for (const file of sources) session.transform(file, readFileSync(file, 'utf8'));
            if (snapshot && !session.writeSnapshot()) throw new Error('the first snapshot was not written');
            for (const [name, edit] of Object.entries(EDITS)) {
              const path = join(root, 'src', edit.file);
              const original = readFileSync(path, 'utf8');
              if (!original.includes(edit.from)) throw new Error(`${edit.file} has no ${edit.from}`);
              const sample = samples.get(name) ?? { save: [], snap: [], recompiled: 0, wrote: false };
              samples.set(name, sample);
              const save = (text: string) => {
                writeFileSync(path, text);
                let start = performance.now();
                const affected = session.changed([{ file: path, event: 'update' }]);
                for (const file of [path, ...affected]) if (sources.includes(file)) session.transform(file, readFileSync(file, 'utf8'));
                const saveMs = performance.now() - start;
                start = performance.now();
                const wrote = snapshot ? session.writeSnapshot() : false;
                return { saveMs, snapMs: performance.now() - start, affected: affected.length, wrote };
              };
              const measured = save(original.replace(edit.from, edit.to));
              sample.save.push(measured.saveMs);
              sample.snap.push(measured.snapMs);
              sample.recompiled = measured.affected;
              sample.wrote = measured.wrote;
              save(original);
            }
          } finally {
            session.close();
          }
        }
        for (const [edit, sample] of samples) {
          const saveMs = Math.round(median(sample.save));
          const snapshotMs = Math.round(median(sample.snap));
          rows.push({ modules: features * 5, backend, edit, snapshot, saveMs, snapshotMs, totalMs: saveMs + snapshotMs, recompiled: sample.recompiled, wrote: sample.wrote });
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}

if (values.json) {
  process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
} else {
  console.log(`median of ${runs} run(s), ms from the save to idle (the 300 ms the plugins wait for saves to settle not counted)`);
  console.log('modules  backend     edit      snapshot  save  snapshot  total  recompiled  wrote');
  for (const row of rows) {
    console.log(
      `${String(row.modules).padStart(7)}  ${row.backend.padEnd(10)}  ${row.edit.padEnd(8)}  ${(row.snapshot ? 'on' : 'off').padEnd(8)}  ${String(row.saveMs).padStart(4)}  ${String(row.snapshotMs).padStart(8)}  ${String(row.totalMs).padStart(5)}  ${String(row.recompiled).padStart(10)}  ${row.snapshot ? (row.wrote ? 'yes' : 'no') : ''}`,
    );
  }
}
