import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import PlannedSequencer from './sequencer.ts';
import TimingReporter from './reporter.ts';

/** For a run on a runner that has nothing else to do, for the shard TACTIQL_SHARD names. */
export const shardedTestOptions = {
  maxWorkers: availableParallelism(),
  sequence: { sequencer: PlannedSequencer },
  runner: fileURLToPath(new URL('runner.ts', import.meta.url)),
  reporters: ['default', ...(process.env.GITHUB_ACTIONS ? ['github-actions' as const] : []), new TimingReporter()],
};
