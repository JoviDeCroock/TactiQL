import { mergeConfig } from 'vitest/config';
import QuickSequencer from './scripts/ci/quick.ts';
import config from './vitest.config.ts';

// For scripts/test-changed.mjs: of the tests it selects, those that fit in two minutes.
export default mergeConfig(config, { test: { sequence: { sequencer: QuickSequencer } } });
