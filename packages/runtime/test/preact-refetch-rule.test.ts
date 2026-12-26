import { describe } from 'vitest';
import { refetchRuleScenarios } from './refetch-rule.ts';
import { bindings, view } from './preact-view.ts';

describe('what is asked again after a mutation (Preact)', () => refetchRuleScenarios(view, bindings));
