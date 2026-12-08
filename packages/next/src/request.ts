/**
 * `@nogql/runtime/request` in a Next.js build (an alias `withNogql()` adds): which render a
 * server component is in, from Next.js's store for the work of one render (a request, a
 * prerender, a `'use cache'` scope), and `after()` to release what `<Hydrate>` filed for
 * the HTML pass when the response ended.
 */
// Not from 'next/server': this module is in the client components' bundle too (with
// `<Hydrate>`, in `@nogql/runtime/react`), where webpack builds refuse an import of `after`
// from it. It runs on the server only.
import { after } from 'next/dist/server/after';
import { workUnitAsyncStorage } from 'next/dist/server/app-render/work-unit-async-storage.external';

export interface RenderScope {
  kind: 'request' | 'prerender';
  id: object;
}

export function currentRender(): RenderScope | undefined {
  const store = workUnitAsyncStorage.getStore() as { type?: string } | undefined;
  if (!store) return undefined;
  // Anything but a request has no visitor: a prerender (at build time, for revalidation,
  // the static shell of partial prerendering) or a cache scope.
  return { kind: store.type === 'request' ? 'request' : 'prerender', id: store };
}

export function afterResponse(release: () => void): boolean {
  try {
    after(release);
    return true;
  } catch {
    return false;
  }
}
