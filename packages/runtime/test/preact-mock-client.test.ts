import { describe } from 'vitest';
import { mockClientScenarios } from './mock-client-views.ts';
import { bindings, view } from './preact-view.ts';

describe('screens on a mock client (Preact)', () => mockClientScenarios(view, bindings as never));
