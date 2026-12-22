/**
 * Feeds (`startPages()`, a `definePages()` definition): installed by the code the compiler writes
 * in each module with a feed's operation, so an app without feeds does not load them.
 */
import { createPages } from './pages.ts';
import { features } from './features.ts';

/** Fills the feeds slot of the runtime (see features.ts). Installing it again keeps the first. */
export function installFeeds(): void {
  features.pages ??= createPages;
}
