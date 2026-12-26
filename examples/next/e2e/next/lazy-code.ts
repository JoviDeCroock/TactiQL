/**
 * A component of `next/dynamic` in the production build: its code loads with the query it reads, once. Next.js gives the
 * `import()` inside `dynamic()` a chunk of its own, and leaves it out of the server's build with `ssr: false`: one more import of
 * the module beside the query would be a second copy to download, and a copy on the server.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { $, click, isHydrated, load, text } from './browser';
import { LAZY_MARKER } from './fixtures/lazy-code';
import { type Bundler, root, until } from './harness';
import { type App, distOf } from './start';

export function lazyCodeOnStart(bundler: Bundler, app: App): void {
  it("loads the code of a next/dynamic component with its query, from the one chunk that has it", async () => {
    const having = (directory: string) => (readdirSync(join(root, distOf(bundler), directory), { recursive: true }) as string[])
      .filter((file) => file.endsWith('.js') && readFileSync(join(root, distOf(bundler), directory, file), 'utf8').includes(LAZY_MARKER));
    expect(having('static'), 'chunks of the browser').toHaveLength(1);
    expect(having('server'), 'files of the server').toEqual([]);

    const { page } = await load(app.server, app.browser, '/e2e/lazy', (page) => isHydrated($(page, '#lazy-none')));
    const console = () => page.virtualConsolePrinter.readAsString();
    const ran = () => page.mainFrame.document.documentElement.getAttribute('data-notes');
    expect(ran()).toBeNull();
    // A todo that is not there renders no notes: only the query can have asked for their code.
    click(page, '#lazy-none');
    await until(() => text(page, '#lazy-detail') === 'none' && ran() === 'ran', 10_000, console);
    expect($(page, '#notes')).toBeNull();
    click(page, '#lazy-one');
    await until(() => text(page, '#notes') === 'by Grace', 10_000, console);
    await page.close();
  });
}
