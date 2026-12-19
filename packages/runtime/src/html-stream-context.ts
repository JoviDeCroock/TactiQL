/**
 * What `hydrationStream().wrap(tree)` gives the tree a server renders (see `html-stream.ts`):
 * its way to insert HTML ahead of each flush, which `<Hydrate>` uses as it uses Next.js's
 * `useServerInsertedHTML` (see `insert-html.ts`), and the render it is, which a request's
 * client is claimed by. One context per process, whichever copy of this module made it: the
 * `@tactiql/runtime/insert-html` entry and the React entry may each load their own.
 */
import { createContext, type Context, type ReactNode } from 'react';

/** Adds what `render` returns to the HTML, each time the server flushes some (see `insert-html.ts`). */
export type InsertHTML = (render: () => ReactNode) => void;

/** One server render through `hydrationStream()`: a visitor's request. */
export interface HtmlStreamScope {
  readonly insert: InsertHTML;
}

const KEY = Symbol.for('tactiql.htmlStream');

export const HtmlStreamContext: Context<HtmlStreamScope | undefined> =
  ((globalThis as { [KEY]?: Context<HtmlStreamScope | undefined> })[KEY] ??= createContext<HtmlStreamScope | undefined>(undefined));
