import { describe } from 'vitest';
import { cacheScenarios } from './cache/suite.ts';
import { bindings, frames, view as base } from './preact-view.ts';

const { StrictMode } = await import('preact/compat');
const view = { ...base, StrictMode, frames };

describe('cache updates (Preact)', () => cacheScenarios(view, bindings));

describe('cache updates (Preact), a { previous } feed', () => cacheScenarios(view, bindings, 'previous'));
