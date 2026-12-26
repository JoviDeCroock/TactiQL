import { describe } from 'vitest';
import { patchScenarios } from './patch.ts';
import { bindings, view } from './react-view.ts';

describe('patch on a mutation (React)', () => patchScenarios(view, bindings));
