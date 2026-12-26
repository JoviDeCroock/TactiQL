import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { fileOf } from './file.ts';
import { type Part, planOf, timings } from './plan.ts';

declare module 'vitest' {
  interface ProvidedContext {
    /** The files of this shard that are cut, by path from the repository root. */
    parts: Record<string, Part>;
  }
}

/**
 * Leaves the files that TACTIQL_SHARD (`<i>/<n>`) has in the plan, the slowest first, so that no worker is left
 * with one while the others are done. Vitest's own --shard refuses more shards than there are files.
 */
export default class PlannedSequencer extends BaseSequencer {
  override async sort(specifications: TestSpecification[]): Promise<TestSpecification[]> {
    const files = [...new Set(specifications.map((specification) => fileOf(specification.moduleId)))].sort();
    const [index, count] = (process.env.TACTIQL_SHARD ?? '1/1').split('/').map(Number) as [number, number];
    const mine = planOf(files, count, Number(this.ctx.config.maxWorkers))[index - 1];
    if (!mine) throw new Error(`There is no shard ${process.env.TACTIQL_SHARD}`);
    const parts = Object.fromEntries([...mine].flatMap(([file, part]) => (part ? [[file, part]] : [])));
    for (const project of new Set(specifications.map((specification) => specification.project)))
      project.provide('parts', parts);
    const seconds = (specification: TestSpecification) => timings[fileOf(specification.moduleId)]?.seconds ?? 0;
    return specifications
      .filter((specification) => mine.has(fileOf(specification.moduleId)))
      .sort((a, b) => seconds(b) - seconds(a));
  }
}
