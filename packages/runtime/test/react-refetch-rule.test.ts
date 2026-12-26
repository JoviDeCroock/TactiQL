import { describe } from 'vitest';
import { refetchRuleScenarios } from './refetch-rule.ts';
import { bindings, view } from './react-view.ts';

describe('what is asked again after a mutation (React)', () => refetchRuleScenarios(view, bindings));
