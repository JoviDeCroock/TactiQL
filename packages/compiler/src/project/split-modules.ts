/**
 * Modules whose id is a project file's with a query. A code splitter asks the bundler for the file again under one, and
 * takes a part out of its text (TanStack Start's `index.tsx?tsr-split=component`, a worker's `job.ts?worker_file`): such a
 * module is compiled as the file it is of. One that holds other text than the file's (`?raw`, `?url`, a part cut out
 * before) is not.
 */
import { sourceText } from '../shared/source-text.ts';

/** Queries that ask for a file as data (webpack hands a loader its text all the same). */
const AS_DATA = /[?&](?:raw|url|inline|no-inline|source)(?:[=&]|$)/;
/** A call that starts an operation and that the compiler has not rewritten: it puts the operation (`$tactiql_...`) first. */
const NOT_COMPILED = /\bstart(?:Query|Pages|Mutation|Subscription)\((?!\s*\$)/;

/**
 * The project's file a module with a query is compiled as, or undefined. `texts` gives the texts known of a file the
 * compiler takes. A part of such a file that starts an operation and holds other text is told to `log`: it would throw at
 * its first render, and nothing before it says why.
 */
export function splitFileOf(id: string, code: string, texts: (file: string) => readonly (string | undefined)[] | undefined, log: (message: string) => void): string | undefined {
  const at = id.indexOf('?');
  const file = at < 0 || AS_DATA.test(id) ? undefined : id.slice(0, at);
  const known = file === undefined ? undefined : texts(file);
  if (!known) return undefined;
  const text = sourceText(code);
  if (known.some((each) => each !== undefined && sourceText(each) === text)) return file;
  const call = /^import\b/m.test(code) ? NOT_COMPILED.exec(code)?.[0] : undefined;
  if (call) {
    log(`${id}: tactiql does not compile this part of the file, which another plugin changed first: its ${call}) throws when it runs. ` +
      'Put tactiql() first in the plugins, or move the component to a file of its own.');
  }
  return undefined;
}
