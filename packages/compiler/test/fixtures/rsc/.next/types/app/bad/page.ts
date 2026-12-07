// What Next.js writes per route into its build directory (`<distDir>/types`, which it adds to
// the tsconfig's `include`): a type check of the page's exports, which imports the page.
import * as entry from '../../../../src/app/bad/page.js';

type TEntry = typeof import('../../../../src/app/bad/page.js');

export const checked: TEntry | typeof entry | undefined = undefined;
