import { Writable } from 'node:stream';
import { hydrationStream, type HydrationStream } from '@tactiql/runtime/react';
import type { ReactNode } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import type { PageRequest } from '../server/index.ts';
import { Page } from './App';
import { connect } from './graphql';

/**
 * The page for one request. Its api is made here, for this visitor alone (their cookie):
 * `hydrationStream()` refuses a client another request rendered with, whose cache would answer
 * this visitor with what the last one fetched. `stream: true`: a `<Later>` part streams after the
 * rest of the page.
 */
export function render(request: PageRequest): Promise<void> {
  if (request.res.destroyed) return Promise.resolve();
  const visitor = new AbortController();
  request.res.once('close', () => visitor.abort());
  const api = connect({
    url: `${request.origin}/graphql`,
    fetchOptions: { headers: { cookie: request.cookie ?? '' } },
    stream: true,
    signal: visitor.signal,
  });
  const html = hydrationStream();
  return respond(html.wrap(<Page api={api} />), html, request);
}

/** Streams `tree` into the template: the scripts `<Hydrate>` sends go ahead of each flush of HTML. */
export function respond(tree: ReactNode, html: HydrationStream, { template, userAgent, res }: PageRequest): Promise<void> {
  const [head, tail] = template.split('<!--app-->') as [string, string];
  // A crawler indexes what it gets: the whole page in one flush, every part in it.
  const crawler = /bot|crawler|spider/i.test(userAgent ?? '');
  return new Promise((resolve) => {
    const body = new Writable({
      write(chunk, _encoding, done) {
        res.write(chunk, done);
      },
      final(done) {
        res.end(tail);
        done();
        resolve();
      },
    });
    const ready = () => {
      if (res.destroyed) return;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.write(head);
      pipe(html.into(body));
    };
    const { pipe, abort } = renderToPipeableStream(tree, {
      onShellReady: crawler ? undefined : ready,
      onAllReady: crawler ? ready : undefined,
      // Thrown above every boundary: an error page, with nothing of the render in it.
      onShellError() {
        if (res.destroyed) return;
        res.writeHead(500, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><title>Error</title><p>Something went wrong.</p>');
        resolve();
      },
      // Thrown in a boundary: the browser renders that part itself.
      onError(error) {
        if (!res.destroyed) console.error(error);
      },
    });
    // The signal stops the queries. Stop React and its output as well.
    res.once('close', () => {
      if (!res.writableFinished) {
        body.destroy();
        abort();
      }
      resolve();
    });
  });
}
