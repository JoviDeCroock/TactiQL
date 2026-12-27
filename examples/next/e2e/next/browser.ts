/**
 * The tab of the Next.js end-to-end test: happy-dom running the client bundle Next serves. A
 * page loaded and hydrated, the GraphQL requests the tab sent (by operation name) beside those of
 * the server components and of the HTML pass, and a load as a browser makes it of a page the
 * server streams (`streamedLoad`), which hydrates its shell before the rest has come.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Browser, type BrowserPage } from 'happy-dom';
import HistoryItemList from 'happy-dom/lib/history/HistoryItemList.js';
import { $ } from '../helpers';
import { clear, log, root, type Server, streaming, until } from './harness';

// happy-dom (20.14.6) drops the entries after the current one on replaceState, as on pushState;
// a browser keeps them. Next replaces the entry it restored on popstate, so a tab had nothing to go
// forward to after history.back(). Replaced in place, as a browser does.
HistoryItemList.prototype.replace = function (this: HistoryItemList, item: HistoryItemList['currentItem']) {
  const index = this.items.indexOf(this.currentItem);
  if (index === -1) throw new Error('Current history item not found');
  this.currentItem = item;
  this.items[index] = item;
};

export { $, click, isHydrated, text } from '../helpers';

/** GraphQL requests the browser (happy-dom) sent, by operation name. */
export const browserRequests: string[] = [];
/**
 * How many requests the page of a window cancelled before their answer came. happy-dom (20.14.6) prints an error for
 * each, "socket hang up", where a browser prints nothing (see `printed`).
 */
const cancelled = new WeakMap<object, number>();
const answered = new WeakSet<object>();
/** The documents a tab is given instead of asking for them, by URL, once (see streamedLoad). */
const documents = new Map<string, string>();

export function newBrowser(): Browser {
  return new Browser({
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
      fetch: {
        interceptor: {
          async beforeAsyncRequest({ request, window }) {
            // happy-dom (20.14.6) gives the tab Node's stream.Transform as TransformStream: a
            // response in parts (@defer), which the runtime reads through a TransformStream,
            // gets the web one, as a browser has it.
            if ((window.TransformStream as unknown) !== TransformStream) Object.assign(window, { TransformStream });
            request.signal.addEventListener('abort', () => {
              if (!answered.has(request)) cancelled.set(window, (cancelled.get(window) ?? 0) + 1);
            });
            // A document streamedLoad has the first of: what the server sent so far.
            const document = request.method === 'GET' ? documents.get(request.url) : undefined;
            if (document !== undefined) {
              documents.delete(request.url);
              return new window.Response(document, { headers: { 'content-type': 'text/html; charset=utf-8' } });
            }
            if (new URL(request.url).pathname !== '/graphql' || request.method !== 'POST') return;
            try {
              const body = (await request.clone().json()) as unknown as { operationName?: string; documentId?: string; query?: string };
              // A request by id alone names its operation through the manifest.
              const named = body.operationName ?? /^(?:query|mutation) (\w+)/.exec(body.query ?? manifestOf()[body.documentId ?? ''] ?? '')?.[1];
              browserRequests.push(named ?? JSON.stringify(body));
            } catch {}
          },
          async afterAsyncResponse({ request }) {
            answered.add(request);
          },
        },
      },
    },
  });
}

/**
 * What a page wrote to its console, without the error happy-dom prints for each request the page cancelled itself: a
 * feed asks its pages again side by side, and drops page two when page one's answer moves its cursor. One more "socket
 * hang up" than the page cancelled is the server's, and stays.
 */
export function printed(page: BrowserPage): string {
  let left = cancelled.get(page.mainFrame.window) ?? 0;
  return page.virtualConsolePrinter.readAsString().replace(/Error: socket hang up\n(?: +at .*\n?)*/g, (error) => (left-- > 0 ? '' : error));
}

/** The operations of a page load: what server components asked (with the server's credentials), the server's HTML pass, the browser. */
export interface Requests {
  server: string[];
  html: string[];
  browser: string[];
}

/** The persisted documents of the last build, by id. */
export function manifestOf(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(join(root, 'persisted-operations.json'), 'utf8'));
  } catch {
    return {};
  }
}

export async function requestsOf(server: Server): Promise<Requests> {
  const entries = await log(server);
  const browser = [...browserRequests];
  // The browser's requests reach the same log, without credentials: the rest is the HTML pass.
  const html = entries.filter((entry) => !entry.credentials).map((entry) => entry.operation);
  for (const operation of browser) html.splice(html.indexOf(operation), 1);
  return { server: entries.filter((entry) => entry.credentials).map((entry) => entry.operation), html, browser };
}

/** Loads a page in the browser, waits until it hydrated and anything it would ask for after, and returns what it asked for. */
export async function load(server: Server, browser: Browser, path: string, ready: (page: BrowserPage) => boolean): Promise<{ page: BrowserPage; requests: Requests }> {
  await clear(server);
  browserRequests.length = 0;
  const page = await open(browser, server.url + path, ready);
  await new Promise((resolve) => setTimeout(resolve, 500));
  return { page, requests: await requestsOf(server) };
}

/** Opens a page in happy-dom, running its scripts, and waits until React has hydrated it. */
export async function open(browser: Browser, url: string, hydrated: (page: BrowserPage) => boolean): Promise<BrowserPage> {
  const page = browser.newPage();
  await page.goto(url);
  await page.waitUntilComplete();
  await until(() => hydrated(page), 20_000, () => page.virtualConsolePrinter.readAsString());
  return page;
}

/** The text a visitor sees: the body's, without the scripts' (inline data a framework streams is not on screen). */
export const visibleText = (page: BrowserPage) => {
  const body = page.mainFrame.document.body.cloneNode(true) as unknown as { querySelectorAll(selector: string): { remove(): void }[]; textContent: string | null };
  for (const element of body.querySelectorAll('script, style, template')) element.remove();
  return body.textContent ?? '';
};

/** Appends HTML a server streamed after the document to a tab's body, running its scripts as a parser does. */
function appendStreamed(page: BrowserPage, html: string): void {
  type Node = { nodeName: string; textContent: string | null; attributes: Iterable<{ name: string; value: string }> };
  const document = page.mainFrame.document as unknown as {
    createElement(name: string): Node & { innerHTML: string; content: { childNodes: Iterable<Node> }; setAttribute(name: string, value: string): void };
    body: { appendChild(node: unknown): void };
  };
  const template = document.createElement('template');
  template.innerHTML = html;
  for (const node of [...template.content.childNodes]) {
    if (node.nodeName !== 'SCRIPT') {
      document.body.appendChild(node);
      continue;
    }
    const script = document.createElement('script');
    for (const { name, value } of node.attributes) script.setAttribute(name, value);
    script.textContent = node.textContent;
    document.body.appendChild(script);
  }
}

/**
 * Run first in a document streamedLoad gives a tab: the document stays `loading`, and its
 * DOMContentLoaded waits for `__e2eLoaded()`, as a browser's waits for the end of a streamed
 * document (Next closes the page's initial payload on it).
 */
const LOADING = `<script>(function () {
  var document = window.document, loaded = false, waiting = [], add = document.addEventListener.bind(document);
  Object.defineProperty(document, 'readyState', { configurable: true, get: function () { return loaded ? 'complete' : 'loading'; } });
  document.addEventListener = function (type, listener, options) {
    if (type === 'DOMContentLoaded' && !loaded) return void waiting.push(listener);
    return add(type, listener, options);
  };
  window.__e2eLoaded = function () {
    loaded = true;
    waiting.splice(0).forEach(function (listener) { listener.call(document, new Event('DOMContentLoaded')); });
  };
})();</script>`;

/**
 * The root row (`0:`) of the RSC payload Next streams with a page, React hydrates the shell from
 * it: first in a script (`self.__next_f.push([1,"0:…`) or after other rows in it (`…\\n0:{…`).
 */
const ROOT_ROW = /self\.__next_f\.push\(\[1,"0:|\\n0:\{/g;

/** Where the payload's root row starts in `html` from `from` on; -1 when it is not in it. */
function rootRowAt(html: string, from = 0): number {
  ROOT_ROW.lastIndex = from;
  return ROOT_ROW.exec(html)?.index ?? -1;
}

/**
 * Where the first part of a streamed document ends: once the shell's HTML (`shell`, its pending
 * element's `id="…"`) and the payload's root row are both in, at the end of the last script
 * closed after them. Next writes a boundary's HTML and its payload rows apart, so the shell can
 * come a chunk before the row it hydrates from (or after it, when the pending element is in a
 * boundary React streams later: a part the HTML pass asks); and a cut inside a tag leaves that
 * script unrun. Undefined until then.
 */
function firstPartEnd(html: string, shell: string): number | undefined {
  const at = html.indexOf(shell);
  const row = rootRowAt(html);
  const end = html.lastIndexOf('</script>');
  return at >= 0 && row >= 0 && end > Math.max(at, row) ? end + '</script>'.length : undefined;
}

/**
 * Loads a page in happy-dom as a browser does when the server streams it: what the server sent
 * until the shell `shell` names and the payload's root row is the document (see
 * `firstPartEnd`), which hydrates first (happy-dom parses a document only once it is whole, and
 * fires DOMContentLoaded then: LOADING holds it back), with what the server sends meanwhile
 * appended as it comes (the caller holds the part on the server); `rest` appends what the server
 * sends after, as it ends, running its scripts (React's that complete a boundary, Next's that
 * feed the payload), then the document is loaded.
 */
export async function streamedLoad(browser: Browser, url: string, { shell, hydrated, timeout }: { shell: string; hydrated: (page: BrowserPage) => boolean; timeout: number }): Promise<{ page: BrowserPage; rest: Promise<void> }> {
  const response = streaming(url);
  await until(() => firstPartEnd(response.text(), shell) !== undefined, timeout, () =>
    `${url}: no shell ${timeout}ms on (${shell} ${response.text().includes(shell) ? 'in' : 'not in'} the HTML, the payload's root row ${rootRowAt(response.text()) >= 0 ? `at ${rootRowAt(response.text())}` : 'not in it'}); the HTML so far ends with: ${response.text().slice(-500)}`);
  const first = response.text().slice(0, firstPartEnd(response.text(), shell));
  if (!first.includes('<head>')) throw new Error(`${url}: no <head> in ${first.slice(0, 300)}`);
  documents.set(url, first.replace('<head>', `<head>${LOADING}`));
  const page = browser.newPage();
  await page.goto(url);
  // What the server sends while the shell hydrates, as it comes: the first part can end inside a payload row, or
  // before a row the shell needs (a loaded server flushes in smaller pieces), and the shell hydrates only once those
  // came. The part is held on the server, so none of this is the part.
  let appended = first.length;
  const more = () => {
    const text = response.text();
    const end = text.lastIndexOf('</script>') + '</script>'.length;
    if (end <= appended) return;
    appendStreamed(page, text.slice(appended, end));
    appended = end;
  };
  await until(() => {
    more();
    return hydrated(page);
  }, 20_000, () =>
    `${url}: not hydrated. The first part ${rootRowAt(first) >= 0 ? 'held' : 'did not hold'} the payload's root row, and ended with: ${first.slice(-200)}; ${appended - first.length} characters came after it. Console: ${page.virtualConsolePrinter.readAsString()}`);
  const rest = response.done.then((html) => {
    appendStreamed(page, html.slice(appended));
    (page.mainFrame.window as unknown as { __e2eLoaded(): void }).__e2eLoaded();
  });
  return { page, rest };
}

/** The window of a tab, for what happy-dom's page does not expose typed. */
export const windowOf = (page: BrowserPage) => page.mainFrame.window as unknown as { history: { back(): void; forward(): void } };

/**
 * Which of these ids show in a tab now, joined: what a visitor sees of a `<Later>` page. Not one
 * inside a hidden element: React streams a boundary's content into `<div hidden>` until its script
 * moves it into place, and it stays there when the boundary is gone by then.
 */
export const shows = (page: BrowserPage, ids: string[]) => ids.filter((id) => $(page, `#${id}`) !== null && $(page, `[hidden] #${id}`) === null).join(',') || 'none of them';
