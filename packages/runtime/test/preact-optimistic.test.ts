import { describe } from 'vitest';
import { optimisticScenarios } from './optimistic/suite.ts';
import { bindings, view } from './preact-view.ts';

describe('optimistic updates (Preact)', () => optimisticScenarios(view, bindings));
