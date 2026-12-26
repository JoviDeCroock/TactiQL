import { describe } from 'vitest';
import { patchScenarios } from './patch.ts';
import { bindings, view } from './preact-view.ts';

describe('patch on a mutation (Preact)', () => patchScenarios(view, bindings));
