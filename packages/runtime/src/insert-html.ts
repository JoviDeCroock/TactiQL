/**
 * Where a framework lets a client component add HTML to what a server streams, ahead of
 * the HTML it rendered: Next.js's `useServerInsertedHTML`. `<Hydrate>` sends the results of
 * queries client components fetched while the server rendered them this way, so the
 * browser does not ask again. Without a framework there is none; `@tactiql/next` puts its
 * own module in place of this one (an alias `withTactiql()` adds).
 */
import type { ReactNode } from 'react';

/** Adds what `render` returns to the HTML, each time the server flushes some. */
export type InsertHTML = (render: () => ReactNode) => void;

/** A hook: the framework's way to insert HTML while a server renders, if it has one. */
export function useInsertHTML(): InsertHTML | undefined {
  return undefined;
}
