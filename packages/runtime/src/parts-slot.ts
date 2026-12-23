/**
 * What the core calls of `<Later>`'s parts (parts.ts) without loading them: an operation with parts
 * (`artifact.parts`, a deferred fragment spread) is compiled into a module that calls
 * `installLater()` of `@tactiql/runtime/later` above it, which fills `features.parts`. Each call
 * here is for such an operation's request, so the module that made its artifact installed them
 * before, and an app with none ships none of parts.ts.
 */
import { features, notInstalled } from './features.ts';
import type { Parts } from './parts.ts';

function partsOf(): Parts {
  if (!features.parts) throw notInstalled('a query with parts (<Later>, @defer)', '@tactiql/runtime/later', 'installLater()');
  return features.parts;
}

export const followParts = (...args: Parameters<Parts['followParts']>): void => partsOf().followParts(...args);
export const partsEnded = (...args: Parameters<Parts['partsEnded']>): boolean => partsOf().partsEnded(...args);
export const place = (...args: Parameters<Parts['place']>): void => partsOf().place(...args);
export const askedAgain = (...args: Parameters<Parts['askedAgain']>): void => partsOf().askedAgain(...args);
export const partGiven = (...args: Parameters<Parts['partGiven']>): boolean => partsOf().partGiven(...args);
export const partsMissing = (...args: Parameters<Parts['partsMissing']>): boolean => partsOf().partsMissing(...args);
