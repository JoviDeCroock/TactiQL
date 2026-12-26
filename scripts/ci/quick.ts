import { availableParallelism, loadavg } from 'node:os';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { fileOf } from './file.ts';
import { quickOf, shareAt, timings } from './plan.ts';

/** How long `pnpm test:changed` may take, builds aside. On a machine that is busy already it runs less, not longer. */
const SECONDS = 60;

/**
 * For `pnpm test:changed`: the quickest tests a change can break, as many as fit in SECONDS, and the test files the
 * change edits (TACTIQL_EDITED), the quickest first. It names the others, which CI runs.
 */
export default class QuickSequencer extends BaseSequencer {
  override async sort(specifications: TestSpecification[]): Promise<TestSpecification[]> {
    const edited = new Set((process.env.TACTIQL_EDITED ?? '').split(',').filter(Boolean));
    const files = specifications.map((specification) => fileOf(specification.moduleId));
    const load = loadavg()[0]!;
    const seconds = Math.round(SECONDS * shareAt(load, availableParallelism()));
    const { run, left } = quickOf(files, seconds * Number(this.ctx.config.maxWorkers), edited);
    if (left.length) {
      this.ctx.logger.log(
        `\nNot run here, too slow to fit in ${seconds} quiet seconds with the others${seconds < SECONDS ? `, fewer than ${SECONDS} at a load of ${Math.round(load)}` : ''} (${left.length} of ${files.length} files):`,
      );
      for (const file of left) this.ctx.logger.log(`  ${file} (${Math.round(timings[file]?.seconds ?? 0)} s)`);
      this.ctx.logger.log(
        'A pull request runs every test, and so does `pnpm test:ci` for a commit without one. Here: `pnpm test:changed --all`.',
      );
    }
    const order = new Map(run.map((file, index) => [file, index]));
    const at = (specification: TestSpecification) => order.get(fileOf(specification.moduleId)) ?? -1;
    return specifications.filter((specification) => at(specification) >= 0).sort((a, b) => at(a) - at(b));
  }
}
