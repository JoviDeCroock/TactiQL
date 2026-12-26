/** `startQuery(todo)`: the scenarios of again.ts in React. */
import { describe } from 'vitest';
import { againScenarios } from './again.ts';
import { bindings, view } from './react-view.ts';

describe('startQuery(todo): the same object again, by its key (React)', () => {
  againScenarios(view, bindings as never);
});
