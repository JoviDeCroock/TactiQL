import { mergeConfig } from 'vitest/config';
import { shardedTestOptions } from './scripts/ci/options.ts';
import config from './vitest.config.ts';

// The tests of vitest.config.ts, spread over CI's runners: `TACTIQL_SHARD=<i>/<n> vitest run --config vitest.ci.config.ts`.
export default mergeConfig(config, { test: shardedTestOptions });
