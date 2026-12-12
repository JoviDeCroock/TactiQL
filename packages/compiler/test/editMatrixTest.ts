/**
 * The edit matrix (`editMatrix.ts`) as a test: one file per fixture and backend, each a whole
 * matrix of every module of the fixture. The files run one after another (`vitest.matrix.config.ts`);
 * each takes an hour or more. It must find nothing, and must have edited every module.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, expect, it } from 'vitest';
import type { BackendName } from '../src/index.ts';
import { compileLimit } from '../../../vitest.shared.ts';
import { closeMatrixParser, groupsOf, runMatrix } from './editMatrix.ts';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * The quiet time of a file not measured yet: each file's limit is `compileLimit` of its seconds
 * alone on a quiet machine, which a run of the four files one at a time measures. Until then,
 * this guess stands in.
 */
export const NOT_YET_MEASURED = 1800;

export function matrixTest(fixture: 'soundness' | 'app', backend: BackendName, quietSeconds: number): void {
  afterAll(() => closeMatrixParser());
  it(`compiles the ${fixture} fixture after every edit of every module as a cold build does, on ${backend}`, async () => {
    const root = join(here, 'fixtures', fixture);
    const { counts, findings } = await runMatrix({ backend, fixture: root });
    const at = (file: string) => file.replace(/^.*?\/src\//, 'src/');
    expect(findings.map((finding) => `${finding.where}: ${finding.edit}, step ${finding.step}: ${at(finding.module)} (${finding.what})`)).toEqual([]);
    // Every module was edited: each can have a line added above everything, and be deleted.
    const modules = groupsOf(root).groups.flat().length;
    expect(counts.edits['a line added above everything']).toBe(modules);
    expect(counts.edits['the module deleted, then created again']).toBe(modules);
    expect(counts.steps).toBeGreaterThan(modules * 4);
  }, compileLimit(quietSeconds));
}
