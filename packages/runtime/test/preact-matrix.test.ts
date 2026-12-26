import { describe } from 'vitest';
import { matrixScenarios } from './matrix.ts';
import { bindings, frames, view } from './preact-view.ts';

describe('policies under each cache setup (Preact)', () => matrixScenarios({ ...view, frames }, bindings));
