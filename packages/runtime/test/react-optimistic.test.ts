import { describe } from 'vitest';
import { optimisticScenarios } from './optimistic/suite.ts';
import { bindings, view } from './react-view.ts';

describe('optimistic updates (React)', () => optimisticScenarios(view, bindings));
