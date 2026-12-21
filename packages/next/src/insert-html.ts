/**
 * `@tactiql/runtime/insert-html` in a Next.js build (an alias `withTactiql()` adds): Next's
 * `useServerInsertedHTML`, which `<Hydrate>` uses to send the results of queries client
 * components fetched while the server rendered them, ahead of their HTML.
 */
import { useContext, type ReactNode } from 'react';
import { ServerInsertedHTMLContext } from 'next/navigation.js';

export function useInsertHTML(): ((render: () => ReactNode) => void) | undefined {
  return useContext(ServerInsertedHTMLContext) ?? undefined;
}
