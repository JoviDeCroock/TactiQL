/**
 * A server's render of a tree to HTML, with the scripts its inserted HTML sends, and the browser that
 * takes them. A test file that imports this mocks `@tactiql/runtime/insert-html` with insert-html-mock.ts.
 */
import { PassThrough } from 'node:stream';
import { createElement, type ReactNode } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { Inserting } from './insert-html-mock.ts';

/** The tree under a request's way to insert HTML, and the scripts it has to insert at each call. */
function inserting(tree: ReactNode) {
  const renders: (() => unknown)[] = [];
  const insert = (render: () => unknown) => void renders.push(render);
  const scripts = () =>
    renders
      .map((render) => render() as { props: { dangerouslySetInnerHTML: { __html: string } } } | null)
      .filter((element) => element !== null)
      .map((element) => element.props.dangerouslySetInnerHTML.__html);
  return { app: createElement(Inserting.Provider, { value: insert }, tree), scripts };
}

/** Renders a tree as one request of a server: its HTML, and the scripts its inserted HTML sent. */
export function renderRequest(tree: ReactNode): Promise<{ html: string; scripts: string[] }> {
  const { app, scripts } = inserting(tree);
  const sent: string[] = [];
  return new Promise((resolve, reject) => {
    const sink = new PassThrough();
    let html = '';
    sink.setEncoding('utf8');
    sink.on('data', (text: string) => (html += text));
    sink.on('end', () => resolve({ html, scripts: sent }));
    sink.on('error', reject);
    const stream = renderToPipeableStream(app, {
      onAllReady: () => {
        // What a framework does as it flushes: the scripts go ahead of the HTML.
        sent.push(...scripts());
        stream.pipe(sink);
      },
      onError: reject,
    });
  });
}

/** One flush of a streaming render: its HTML, and the scripts inserted ahead of it (as Next.js does). */
export interface Flush {
  html: string;
  scripts: string[];
}

/**
 * Renders a tree as one request of a server whose renderer streams: each flush React makes
 * (`destination.flush()`, called after each), with the scripts the inserted HTML sends ahead
 * of it. `flushed(n)` resolves once there are n flushes, and rejects when the response ended
 * (or the render failed) before; `done` resolves once the response ended, and rejects on a render
 * error, unless `onError` takes those. `abort` is the renderer's (the visitor left, or the server's
 * own timeout).
 */
export function streamRequest(tree: ReactNode, onError?: (error: unknown) => void) {
  const { app, scripts } = inserting(tree);
  const flushes: Flush[] = [];
  const waiting = new Set<() => void>();
  let html = '';
  const sink = new PassThrough();
  sink.setEncoding('utf8');
  sink.on('data', (text: string) => (html += text));
  const flush = () => {
    if (!html) return;
    flushes.push({ html, scripts: scripts() });
    html = '';
    for (const check of [...waiting]) check();
  };
  Object.assign(sink, { flush });
  let abort: (reason?: unknown) => void = () => {};
  const done = new Promise<void>((resolve, reject) => {
    sink.on('end', () => {
      flush();
      // Next.js asks for inserted HTML once more when the stream ends (its head insertion's `flush`): what came since the last flush.
      const tail = scripts();
      if (tail.length) flushes.push({ html: '', scripts: tail });
      resolve();
    });
    sink.on('error', reject);
    const stream = renderToPipeableStream(app, {
      onShellReady: () => void stream.pipe(sink),
      onShellError: reject,
      onError: onError ?? reject,
    });
    abort = (reason) => stream.abort(reason);
  });
  const flushed = (count: number) =>
    new Promise<void>((resolve, reject) => {
      const check = () => {
        if (flushes.length < count) return;
        waiting.delete(check);
        resolve();
      };
      waiting.add(check);
      check();
      done.then(() => {
        if (flushes.length < count)
          reject(new Error(`the render ended after ${flushes.length} flush(es); the test waited for flush ${count}`));
      }, reject);
    });
  return { flushes, flushed, done, abort };
}

/**
 * What React's streaming runtime does once a boundary's HTML arrived (`$RC`), at once: the
 * segment takes the place of the boundary's fallback, the boundary is marked complete and
 * React told. Its scripts are left out of the page (they only run once, in the browser).
 */
export function reveal(container: Element): void {
  for (const script of [...container.querySelectorAll('script')]) script.remove();
  for (const segment of [...container.querySelectorAll('div[hidden][id^="S:"]')]) {
    const boundary = container.querySelector(`template[id="B:${segment.id.slice(2)}"]`);
    segment.remove();
    // React rendered the boundary itself meanwhile: the segment goes, as `$RC` does.
    if (!boundary) continue;
    const start = boundary.previousSibling as Comment & { _reactRetry?: () => void };
    const parent = boundary.parentNode!;
    let node: ChildNode | null = boundary;
    let depth = 0;
    while (node) {
      if (node.nodeType === 8) {
        const data = (node as Comment).data;
        if (data === '/$') {
          if (depth === 0) break;
          depth--;
        } else if (data === '$' || data === '$?' || data === '$!') depth++;
      }
      const next: ChildNode | null = node.nextSibling;
      parent.removeChild(node);
      node = next;
    }
    while (segment.firstChild) parent.insertBefore(segment.firstChild, node);
    start.data = '$';
    start._reactRetry?.();
  }
}

/** The browser half's React, after the server half: with a DOM, which react-dom looks for when it loads. */
export async function browser() {
  // The server's renderer leaves the context values of its last render in place (a server never runs the browser's): a render without providers takes them back.
  await renderRequest(createElement('p'));
  await import('./dom.ts');
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  return { React: await import('react'), ReactDOM: await import('react-dom/client') };
}
