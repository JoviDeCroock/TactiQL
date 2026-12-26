import { describe } from 'vitest';
import { laterScenarios } from './later/suite.ts';
import { bindings, view } from './react-view.ts';

const { memo, lazy } = await import('react');

describe('<Later> (React)', () => laterScenarios(view, bindings, memo, lazy as never));
