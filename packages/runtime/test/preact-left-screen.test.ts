/** A screen that left asks nothing: the scenarios of left-screen.ts in Preact (no window: Preact runs a removed component's cleanups as it unmounts it). */
import { describe } from 'vitest';
import { leftScreenScenarios } from './left-screen.ts';
import { bindings, view } from './preact-view.ts';

const { StrictMode } = await import('preact/compat');
const { useEffect, useLayoutEffect } = await import('preact/hooks');

describe('a screen that left the tree (Preact)', () => {
  leftScreenScenarios(
    { ...view, StrictMode },
    bindings as never,
    { useEffect, useLayoutEffect, remountsShown: true } as never,
  );
});
