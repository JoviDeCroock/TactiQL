/** What a test mocks `@tactiql/runtime/request` with: the framework's render store and `after()`, as `@tactiql/next` gives them. */
export const framework = {
  /** Set by each test's "request". */
  scope: undefined as { kind: 'request' | 'private' | 'prerender' | 'cache'; name?: string } | undefined,
  /** What `after()` was given: run when the test ends the response. */
  released: [] as (() => void)[],
  hasAfter: true,
};
export const currentRender = () => framework.scope;
export const requestSignal = () => undefined;
export function afterResponse(release: () => void) {
  if (!framework.hasAfter) return false;
  framework.released.push(release);
  return true;
}
