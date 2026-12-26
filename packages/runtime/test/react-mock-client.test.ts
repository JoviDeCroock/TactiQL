import { describe } from 'vitest';
import { mockClientScenarios } from './mock-client-views.ts';
import { bindings, view } from './react-view.ts';

describe('screens on a mock client (React)', () => mockClientScenarios(view, bindings as never));
