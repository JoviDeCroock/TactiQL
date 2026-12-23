/**
 * `<Later>`'s parts: what places the objects a response's parts arrive on and follows its rest
 * (parts.ts). Code the tactiql compiler writes calls `installLater()` above each operation with
 * parts (a deferred fragment spread); an app without any does not ship them.
 */
import { features } from './features.ts';
import { parts } from './parts.ts';

/** Fills the runtime's slot for parts: installing it twice keeps the first. */
export function installLater(): void {
  features.parts ??= parts;
}
