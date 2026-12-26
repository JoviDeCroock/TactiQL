/**
 * The code of lazy components (`lazy()`, `next/dynamic`) loaded with the query they read: code the tactiql compiler writes
 * calls `installLazyCode()` below a query that renders some for certain, with their imports. Without it a component's code is
 * asked for when it renders, after the query's answer: a second trip to the network.
 */
import { features } from './features.ts';

/** An import (nothing where a bundler left out the loader that has it), and the Boolean variables of the query that say its component renders (all of them; none: it always does). */
export type LazyCode = readonly [load: () => Promise<unknown> | undefined, when?: readonly string[]];

/** What each artifact's queries have left to load: an import runs once, whichever variables it was for. */
const waiting = new WeakMap<object, readonly LazyCode[]>();

function load(artifact: object, variables: Readonly<Record<string, unknown>>): void {
  const codes = waiting.get(artifact);
  // A server renders the component as it always did: `dynamic(..., { ssr: false })` must not load there.
  if (!codes || typeof window === 'undefined') return;
  const left = codes.filter(([start, when]) => {
    if (when?.some((name) => variables[name] !== true)) return true;
    // One that fails is not reported here: the component's own import fails when it renders, where a boundary shows it.
    start()?.catch(() => {});
    return false;
  });
  if (left.length) waiting.set(artifact, left);
  else waiting.delete(artifact);
}

/** Loads the code of a query's lazy components as the query is asked. */
export function installLazyCode(artifact: object, codes: readonly LazyCode[]): void {
  features.code ??= load;
  waiting.set(artifact, codes);
}
