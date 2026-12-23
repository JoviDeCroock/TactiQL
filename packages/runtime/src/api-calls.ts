/**
 * The api's calls outside a render: `api.preload()`, `api.pages()`, `api.watch()` and
 * `api.setDirectives()`. Code the tactiql compiler writes calls `installApiCalls()` in each module
 * that reads one of them off an api; an app that calls none does not ship them.
 */
import { apiCalls } from './client.ts';
import { features } from './features.ts';

/** Fills the runtime's slot for the api's calls: installing it twice keeps the first. */
export function installApiCalls(): void {
  features.api ??= apiCalls;
}
