/**
 * Where a framework lets a client component add HTML to what a server streams, ahead of
 * the HTML it rendered: Next.js's `useServerInsertedHTML`, or `hydrationStream()` from
 * `@tactiql/runtime/react` in a server of your own. `<Hydrate>` sends the results of
 * queries client components fetched while the server rendered them this way, so the
 * browser does not ask again. `@tactiql/next` puts its own module in place of this one (an
 * alias `withTactiql()` adds).
 */
import { useContext } from 'react';
import { HtmlStreamContext, type InsertHTML } from './html-stream-context.ts';

export type { InsertHTML };

/** A hook: the way to insert HTML while a server renders, if there is one (`hydrationStream().wrap`). */
export function useInsertHTML(): InsertHTML | undefined {
  return useContext(HtmlStreamContext)?.insert;
}
