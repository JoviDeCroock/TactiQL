/**
 * The values a call writes (written-values.ts): a mutation's optimistic value and `patch`, shown
 * while it runs. Code the tactiql compiler writes calls `installPatches()` in each module with a
 * mutation call that has one; an app without any does not ship them. The part holds no state of
 * its own: loaded late (the chunk of a lazy route), it does what it does when it was there from
 * the start.
 */
import { features } from './features.ts';
import { values } from './written-values.ts';

/** Fills the runtime's slot for optimistic values and patches: installing it twice keeps the first. */
export function installPatches(): void {
  features.patches ??= values;
}
