/**
 * The edit matrix (`editMatrix.ts`) as a test: one file per fixture and backend, each a whole
 * matrix of every module of the fixture. The files run one after another (`vitest.matrix.config.ts`);
 * each takes an hour or more. It must find nothing, and must have edited every module.
 * `TACTIQL_MATRIX_PART=2/6` runs the second of six parts of each: every sixth group and every sixth
 * kind of edit of the whole project. `pnpm test:matrix:ci` runs all parts of all files on GitHub.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, expect, it } from 'vitest';
import type { BackendName } from '../src/index.ts';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  closeMatrixParser,
  groupsOf,
  runMatrix,
  type MatrixFinding,
  type MatrixOptions,
  type MatrixProgress,
} from './editMatrix.ts';

const here = dirname(fileURLToPath(import.meta.url));

/** A local run can take longer than the machine stays awake. Never reuse a group in CI, in a part,
 * on a dirty checkout or after the compiler, checker or fixture (including generated files) changes. */
function checkpoints(
  fixture: string,
  backend: BackendName,
  sources: string[],
): Pick<MatrixOptions, 'resume' | 'onGroup'> {
  if (process.env.CI || process.env.TACTIQL_MATRIX_PART || process.env.TACTIQL_MATRIX_RESUME !== '1') return {};
  const git = (...args: string[]) => spawnSync('git', args, { cwd: here, encoding: 'utf8' });
  const status = git('status', '--porcelain');
  const head = git('rev-parse', 'HEAD');
  if (status.status !== 0 || status.stdout || head.status !== 0) {
    console.log('The edit matrix needs a clean Git checkout to resume. Running every group.');
    return {};
  }
  const modules = join(here, '../../../node_modules');
  const root = join(here, 'fixtures', fixture);
  const inputs = createHash('sha256').update(
    [head.stdout, process.version, process.platform, process.arch, backend].join('\0'),
  );
  for (const file of [
    join(modules, backend, 'package.json'),
    join(root, 'schema.graphql'),
    join(root, 'tsconfig.json'),
    ...sources,
  ]) {
    inputs.update(file).update('\0').update(readFileSync(file)).update('\0');
  }
  const stamp = (progress: MatrixProgress) => inputs.copy().update(JSON.stringify(progress)).digest('hex');
  const file = join(modules, '.cache', 'tactiql', `${fixture}-${backend}.json`);
  mkdirSync(dirname(file), { recursive: true });
  let resume: MatrixProgress | undefined;
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    if (saved.stamp === stamp(saved.progress)) resume = saved.progress;
  } catch {
    // Missing or incomplete progress means a fresh run.
  }
  if (resume) console.log(`${fixture} (${backend}): resuming after ${resume.done} groups`);
  return {
    ...(resume && { resume }),
    onGroup(done, _total, counts, differences) {
      if (differences) return;
      const progress = { done, counts };
      const temporary = `${file}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify({ stamp: stamp(progress), progress }));
      renameSync(temporary, file);
    },
  };
}

/**
 * The quiet time of a file not measured yet: each file's limit is `compileLimit` of its seconds
 * alone on a quiet machine, which a run of the four files one at a time measures. Until then,
 * this guess stands in.
 */
export const NOT_YET_MEASURED = 1800;

/** The part of a run split over machines, as `TACTIQL_MATRIX_PART` gives it: whether this one has the item at an index. */
function part(): (index: number) => boolean {
  const given = process.env.TACTIQL_MATRIX_PART;
  if (!given) return () => true;
  const [, own, of] = (/^([1-9]\d*)\/([1-9]\d*)$/.exec(given) ?? []).map(Number);
  if (!own || !of || own > of)
    throw new Error(`TACTIQL_MATRIX_PART is ${given}: write the part and the number of parts, 2/6`);
  return (index) => index % of === own - 1;
}

export function matrixTest(fixture: 'soundness' | 'app', backend: BackendName, quietSeconds: number): void {
  afterAll(() => closeMatrixParser());
  it(
    `compiles the ${fixture} fixture after every edit of every module as a cold build does, on ${backend}`,
    async () => {
      const root = join(here, 'fixtures', fixture);
      const { groups, shared } = groupsOf(root);
      const at = (file: string) => file.replace(/^.*?\/src\//, 'src/');
      const describe = (finding: MatrixFinding) =>
        `${finding.where}: ${finding.edit}, step ${finding.step}: ${at(finding.module)} (${finding.what})`;
      const trace = process.env.TACTIQL_MATRIX_TRACE;
      const mine = part();
      let printed = 0;
      const { counts, findings } = await runMatrix({
        backend,
        fixture: root,
        groups: mine,
        wholeProject: mine,
        ...checkpoints(fixture, backend, [...shared, ...groups.flat()]),
        onFinding(finding) {
          // A run can take hours. Show the first differences while it continues through every edit.
          if (!trace || printed++ >= 10) return;
          const { session, cold } = finding;
          let i = 0;
          while (i < session.length && session[i] === cold[i]) i++;
          const excerpt = (text: string) => text.slice(Math.max(0, i - 60), i + 120);
          console.log(`${fixture} (${backend}) mismatch: ${describe(finding)}`, {
            session: excerpt(session),
            cold: excerpt(cold),
          });
        },
      });
      if (trace)
        console.log(
          `${fixture} (${backend}): ${counts.groups} groups, ${counts.steps} steps, ${counts.outputs} outputs, ${counts.snapshots} snapshots, ${findings.length} differences`,
          counts.edits,
        );
      expect(findings.map(describe)).toEqual([]);
      // Every module (of this part) was edited: each can have a line added above everything, and be deleted.
      const modules = groups.filter((_group, index) => mine(index)).flat().length;
      expect(counts.edits['a line added above everything']).toBe(modules);
      expect(counts.edits['the module deleted, then created again']).toBe(modules);
      expect(counts.steps).toBeGreaterThan(modules * 4);
      // An error in every project's shared files would leave only absent snapshots to compare.
      expect(counts.snapshots).toBeGreaterThan(0);
    },
    compileLimit(quietSeconds),
  );
}
