/** `startQuery(todo)`: the scenarios of again.ts in Preact. */
import { describe } from 'vitest';
import { againScenarios } from './again.ts';
import { bindings, view } from './preact-view.ts';

describe('startQuery(todo): the same object again, by its key (Preact)', () => {
  againScenarios(view, bindings as never);
});
