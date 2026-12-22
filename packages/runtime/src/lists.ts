/**
 * The lists of `insert` and `remove` (list-overlays.ts): what shows an object in a list and takes
 * it out while a mutation runs, or with a subscription's events. Code the tactiql compiler writes
 * calls `installLists()` in each module with a mutation or a subscription that inserts or removes;
 * an app without any does not ship them. The part holds no state of its own: loaded late (the
 * chunk of a lazy route), it does what it does when it was there from the start.
 */
import { features } from './features.ts';
import { lists } from './list-overlays.ts';

/** Fills the runtime's slot for the lists of `insert` and `remove`: installing it twice keeps the first. */
export function installLists(): void {
  features.lists ??= lists;
}
