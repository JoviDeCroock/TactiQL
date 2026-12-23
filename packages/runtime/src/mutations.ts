/**
 * Mutations, subscription events and `api.accept()`: the store that patches what is on screen
 * with their results and decides which queries to ask again (optimistic.ts, refetch-rule.ts).
 * Code the tactiql compiler writes calls `installMutations()` in each module with a mutation or a
 * subscription, or that calls `api.accept()`; an app without any does not ship the store. The
 * views mounted before it is installed (a mutation in a lazy route) are in the core's registry
 * (views.ts), and the store decides for them as for its own.
 */
import { accept } from './accept.ts';
import { calls } from './calls.ts';
import { features } from './features.ts';
import { store } from './optimistic.ts';

/** Fills the runtime's slot for mutations: installing it twice keeps the first. */
export function installMutations(): void {
  features.store ??= { ...store, accept };
  features.calls ??= calls;
}
