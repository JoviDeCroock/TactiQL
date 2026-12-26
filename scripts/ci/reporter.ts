import { mkdirSync, writeFileSync } from 'node:fs';
import type { RunnerTask } from 'vitest';
import type { Reporter, TestModule } from 'vitest/node';
import { fileOf } from './file.ts';
import type { Timings } from './plan.ts';

/** Writes what each file and piece took to TACTIQL_CI_TIMINGS, for `node scripts/ci/timings.ts`. */
export default class TimingReporter implements Reporter {
  onTestRunEnd(modules: readonly TestModule[]): void {
    const path = process.env.TACTIQL_CI_TIMINGS;
    if (!path) return;
    const times: Timings = {};
    for (const module of modules) {
      const pieces: Record<string, number> = {};
      const visit = (task: RunnerTask): void => {
        const { piece } = task.meta;
        // A piece may be several tests. One that another shard runs has no duration.
        if (piece !== undefined && task.result?.duration)
          pieces[piece] = (pieces[piece] ?? 0) + task.result.duration / 1000;
        else if (task.type === 'suite') task.tasks.forEach(visit);
      };
      const { task } = module as unknown as { task: RunnerTask };
      visit(task);
      const { duration, collectDuration, setupDuration, prepareDuration, environmentSetupDuration } =
        module.diagnostic();
      times[fileOf(module.moduleId)] = {
        seconds: (duration + collectDuration + setupDuration + prepareDuration + environmentSetupDuration) / 1000,
        pieces,
      };
    }
    mkdirSync(new URL('.', `file://${path}`), { recursive: true });
    writeFileSync(path, JSON.stringify(times));
  }
}
