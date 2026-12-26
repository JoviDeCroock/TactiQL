import { describe } from 'vitest';
import { matrixScenarios } from './matrix.ts';
import { bindings, view } from './react-view.ts';

describe('policies under each cache setup (React)', () => matrixScenarios(view, bindings));
