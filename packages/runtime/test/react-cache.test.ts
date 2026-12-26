import { describe } from 'vitest';
import { cacheScenarios } from './cache/suite.ts';
import { bindings, view } from './react-view.ts';

describe('cache updates (React)', () => cacheScenarios(view, bindings));

describe('cache updates (React), a { previous } feed', () => cacheScenarios(view, bindings, 'previous'));
