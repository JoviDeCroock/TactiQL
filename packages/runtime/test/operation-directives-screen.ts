/** What the operation-directives tests over a cache show and wait for, in React and Preact (happy-dom). */
import type { Client } from '@urql/core';
import { viewOf, type Framework } from './compiled-project.ts';
import { window } from './dom.ts';
import { until } from './scenarios.ts';

/**
 * The components under the client's Provider, each under a boundary, shown again by `show`; every text
 * the view showed while a check was polled, split at `;` (what a part showed in between is seen,
 * not only where it ended).
 */
export async function screen(framework: Framework, client: Client) {
  const view = await viewOf(framework, window as never);
  const { Provider, QueryBoundary } = view.bindings;
  const seen: string[][] = [];
  const look = () => {
    const parts = view.text().split(';');
    seen.push(parts);
    return parts;
  };
  // Every render of a boundary's fallback, also one no check was polled during.
  const fallbacks = { count: 0 };
  const Pending = () => {
    fallbacks.count++;
    return 'loading;';
  };
  return {
    seen,
    fallbacks,
    // Each under its own boundary: one that suspends leaves the others on screen.
    show: (...components: unknown[]) =>
      view.render(
        view.h(
          Provider,
          { value: client },
          ...components.map((component, key) =>
            view.h(
              QueryBoundary,
              { key, pending: view.h(Pending), fallback: (error: Error) => `failed: ${error.message};` },
              Array.isArray(component) ? view.h(component[0], component[1]) : view.h(component),
            ),
          ),
        ),
      ),
    until: (check: (parts: string[]) => void) => until(() => check(look())),
    /** What shows over a while, every few milliseconds: what flashes in between is seen. */
    watch: async (ms: number) => {
      for (const end = Date.now() + ms; Date.now() < end;) {
        look();
        await new Promise((settle) => setTimeout(settle, 5));
      }
    },
    text: () => view.text(),
    unmount: () => view.unmount(),
  };
}

/** Once no request was sent for a while (what was asked as readers mounted has answered: the fixture's server answers at once). */
export async function settled(sent: readonly unknown[]): Promise<void> {
  for (let count = -1; count !== sent.length;) {
    count = sent.length;
    await new Promise((settle) => setTimeout(settle, 50));
  }
}
