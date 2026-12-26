import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { fileOf } from './file.ts';
import { quickOf, timings } from './plan.ts';

/** How long `pnpm test:changed` may take on a quiet machine, builds aside. */
const SECONDS = 60;

/**
 * For `pnpm test:changed`: the quickest tests a change can break, as many as fit in SECONDS, and the test files the
 * change edits (TACTIQL_EDITED), the quickest first. It names the others, which CI runs.
 */
export default class QuickSequencer extends BaseSequencer {
  override async sort(specifications: TestSpecification[]): Promise<TestSpecification[]> {
    const edited = new Set((process.env.TACTIQL_EDITED ?? '').split(',').filter(Boolean));
    const files = specifications.map((specification) => fileOf(specification.moduleId));
    const { run, left } = quickOf(files, SECONDS * Number(this.ctx.config.maxWorkers), edited);
    if (left.length) {
      this.ctx.logger.log(
        `\nNot run here, too slow to fit in ${SECONDS} seconds with the others (${left.length} of ${files.length} files):`,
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
