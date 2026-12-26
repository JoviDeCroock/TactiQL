import { describe } from 'vitest';
import { connectScenarios } from './connect.ts';
import { nestedScenarios } from './nested/suite.ts';
import { policyScenarios } from './policy.ts';
import { scenarios } from './scenarios/suite.ts';
import { verifyScenarios } from './verify-scenarios.ts';
import { bindings, view } from './preact-view.ts';

describe('refetch and startPages (Preact)', () => {
  scenarios(view, bindings);
  scenarios(view, bindings, 'previous');
});

describe('the development check of hoisted arguments (Preact)', () => {
  verifyScenarios(view, bindings);
});

describe('definitions preloaded with connect(client), then rendered (Preact)', () => {
  connectScenarios(view, bindings);
});

describe('QueryBoundary, skipping, polling, keepPrevious, useAction and hydration (Preact)', () => {
  policyScenarios(view, bindings);
});

describe('feeds whose first page comes with their parent (Preact)', () => {
  nestedScenarios(view, bindings);
  nestedScenarios(view, bindings, 'previous');
});
