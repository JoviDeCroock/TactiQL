/** A screen that left asks nothing: the scenarios of left-screen.ts in React. */
import { describe } from 'vitest';
import { leftScreenScenarios } from './left-screen.ts';
import { bindings, view } from './react-view.ts';

const { Activity, useEffect, useLayoutEffect } = await import('react');

describe('a screen that left the tree (React)', () => {
  leftScreenScenarios(view, bindings as never, { useEffect, useLayoutEffect, Activity } as never);
});
