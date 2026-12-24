import { mergeConfig } from 'vitest/config';
import { shardedTestOptions } from '../../scripts/ci/options.ts';
import config from './vitest.config.ts';

// The end-to-end test, spread over CI's runners. One worker: its tests add and edit the example's routes.
export default mergeConfig(config, { test: { ...shardedTestOptions, maxWorkers: 1 } });
