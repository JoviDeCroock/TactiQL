import { describe } from 'vitest';
import { laterScenarios } from './later/suite.ts';
import { bindings, view } from './preact-view.ts';

const { memo, lazy } = await import('preact/compat');

describe('<Later> (Preact)', () => laterScenarios(view, bindings, memo, lazy as never));
