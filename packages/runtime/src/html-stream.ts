/**
 * Server rendering of your own with React (no server components): `hydrationStream()` gives a
 * render the way to insert HTML that Next.js gives `<Hydrate>` (`useServerInsertedHTML`), for
 * `renderToPipeableStream` (`into`) and `renderToReadableStream` (`transform`). What client
 * components fetch while the server renders them goes out in a script ahead of each flush of
 * HTML, so the browser hydrates every boundary from what the server had, asking nothing.
 *
 * It is also a request scope: a client renders in one `hydrationStream()` only, unless it was
 * made with `connect({ shared: true })`. A client that served an earlier request holds that
 * request's results, and its cache would answer this visitor with them.
 */
import { createElement, Fragment, isValidElement, useContext, type ReactElement, type ReactNode } from 'react';
import type { Client } from '@urql/core';
import { Provider } from 'urql';
import { HtmlStreamContext, type HtmlStreamScope, type InsertHTML } from './html-stream-context.ts';
import { HydrateNow, type HydrateProps } from './hydrate.ts';
import { HydrateClient } from './hydrate-client.ts';
import { hydrates, isSharedClient, takeHydration } from './hydration.ts';
import type { DirectiveValues } from './directives.ts';
import { mockClients } from './mock-mark.ts';

declare const process: { env: { NODE_ENV?: string } };

/** What `into` writes to: a Node.js writable (an `http.ServerResponse`, Express's `res`), as React's `pipe` takes it. */
export interface PipeDestination {
  write(chunk: Uint8Array | string, ...rest: never[]): boolean;
  end(...rest: never[]): unknown;
  on(event: string, listener: (...args: never[]) => void): unknown;
  /** Compression middlewares give one: called after each flush of HTML. */
  flush?(): void;
}

export interface HydrationStreamOptions {
  /** The nonce of the page's Content-Security-Policy for inline scripts: the scripts carry it (give React's renderer the same). */
  nonce?: string;
}

export interface HydrationStream {
  /** The tree to render: `<Hydrate>` below it sends what the server fetched through this stream. */
  wrap(tree: ReactNode): ReactNode;
  /**
   * What `renderToPipeableStream`'s `pipe` writes to, in place of `destination`: the scripts go
   * ahead of each flush of HTML (in the `<head>` when React renders the whole document).
   */
  into<W extends PipeDestination>(destination: W): W;
  /** For `renderToReadableStream`: `stream.pipeThrough(html.transform)`, the scripts ahead of each flush of HTML. */
  readonly transform: TransformStream<Uint8Array, Uint8Array>;
}

/**
 * One server render's way to send what client components fetched, a script ahead of each flush
 * of HTML. One per request:
 *
 *     const html = hydrationStream();
 *     const { pipe } = renderToPipeableStream(html.wrap(<Hydrate api={api} url="/graphql"><App /></Hydrate>), {
 *       onShellReady() { pipe(html.into(res)); },
 *     });
 */
export function hydrationStream(options: HydrationStreamOptions = {}): HydrationStream {
  streams.used = true;
  const renders: (() => ReactNode)[] = [];
  const insert: InsertHTML = (render) => void renders.push(render);
  const scope: HtmlStreamScope = { insert };
  const open = options.nonce === undefined ? '<script>' : `<script nonce="${escapeAttribute(options.nonce)}">`;
  const pending = (): string => {
    let html = '';
    for (const render of renders) html += htmlOf(render(), open);
    return html;
  };
  let transform: TransformStream<Uint8Array, Uint8Array> | undefined;
  return {
    wrap: (tree) => createElement(HtmlStreamContext.Provider, { value: scope }, tree),
    into: <W extends PipeDestination>(destination: W): W => intoDestination(destination, pending),
    get transform() {
      return (transform ??= bufferedTransform(pending));
    },
  };
}

const encoder = new TextEncoder();
const HEAD_END = encoder.encode('</head>');

/** Whether HTML starts a document (React renders `<html>`): the scripts of its first flush go in its `<head>`. */
function startsDocument(chunk: Uint8Array | string): boolean {
  const text = (typeof chunk === 'string' ? chunk.slice(0, 32) : new TextDecoder().decode(chunk.subarray(0, 32))).trimStart().toLowerCase();
  return text.startsWith('<!doctype') || text.startsWith('<html');
}

function indexOf(bytes: Uint8Array, pattern: Uint8Array): number {
  outer: for (let at = 0; at + pattern.length <= bytes.length; at++) {
    for (let each = 0; each < pattern.length; each++) if (bytes[at + each] !== pattern[each]) continue outer;
    return at;
  }
  return -1;
}

/** How many of the last bytes may be the start of a `</head>` whose end is in the next write. */
function headBegun(bytes: Uint8Array): number {
  for (let length = Math.min(HEAD_END.length - 1, bytes.length); length > 0; length--) {
    if (indexOf(bytes.subarray(bytes.length - length), HEAD_END.subarray(0, length)) === 0) return length;
  }
  return 0;
}

const asBytes = (chunk: Uint8Array | string): Uint8Array => (typeof chunk === 'string' ? encoder.encode(chunk) : chunk);

/**
 * React writes a flush as one or more `write` calls and then calls `flush()`: the scripts go
 * ahead of the first write of each flush, never inside one (a write may end in the middle of a
 * tag). In a document's first flush they go before its `</head>`.
 */
function intoDestination<W extends PipeDestination>(destination: W, pending: () => string): W {
  let atFlush = true;
  let first = true;
  /** A document's first flush, its scripts waiting for its `</head>`. */
  let inHead: string | undefined;
  /** The end of the last write, kept back while it may be the start of the `</head>` (React cuts where its buffer is full). */
  let begun: Uint8Array | undefined;
  /** The document has no `</head>` so far: what was kept back goes out, then the scripts. */
  const withoutHead = () => {
    if (begun) destination.write(begun);
    if (inHead) destination.write(inHead);
    begun = inHead = undefined;
  };
  const write = (chunk: Uint8Array | string, ...rest: never[]): boolean => {
    if (atFlush) {
      atFlush = false;
      const html = pending();
      if (first && startsDocument(chunk)) inHead = html;
      else if (html) destination.write(html);
      first = false;
    }
    if (inHead !== undefined) {
      let bytes = asBytes(chunk);
      if (begun) {
        const joined = new Uint8Array(begun.length + bytes.length);
        joined.set(begun);
        joined.set(bytes, begun.length);
        bytes = joined;
        begun = undefined;
      }
      const at = indexOf(bytes, HEAD_END);
      if (at !== -1) {
        destination.write(bytes.subarray(0, at));
        if (inHead) destination.write(inHead);
        inHead = undefined;
        return destination.write(bytes.subarray(at), ...rest);
      }
      const kept = headBegun(bytes);
      // A copy: React fills its buffer again.
      if (kept) begun = bytes.slice(bytes.length - kept);
      return destination.write(bytes.subarray(0, bytes.length - kept), ...rest);
    }
    return destination.write(chunk, ...rest);
  };
  const flush = () => {
    withoutHead();
    atFlush = true;
    destination.flush?.();
  };
  const end = (...rest: never[]) => {
    withoutHead();
    const html = pending();
    if (html) destination.write(html);
    return destination.end(...rest);
  };
  return new Proxy(destination, {
    get(target, key) {
      if (key === 'write') return write;
      if (key === 'flush') return flush;
      if (key === 'end') return end;
      const value = Reflect.get(target, key, target) as unknown;
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

/**
 * React enqueues a flush's chunks at once, in one task, with nothing that marks its end: the
 * chunks of a task go out together, the scripts ahead of them (as Next.js does).
 */
function bufferedTransform(pending: () => string): TransformStream<Uint8Array, Uint8Array> {
  let buffered: Uint8Array[] = [];
  let scheduled = false;
  let first = true;
  const send = (controller: TransformStreamDefaultController<Uint8Array>) => {
    if (!buffered.length) return;
    const chunks = buffered;
    buffered = [];
    const html = pending();
    if (first && startsDocument(chunks[0]!)) {
      const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
      const all = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        all.set(chunk, offset);
        offset += chunk.length;
      }
      const at = indexOf(all, HEAD_END);
      first = false;
      if (at === -1) {
        controller.enqueue(all);
        if (html) controller.enqueue(encoder.encode(html));
      } else {
        controller.enqueue(all.subarray(0, at));
        if (html) controller.enqueue(encoder.encode(html));
        controller.enqueue(all.subarray(at));
      }
      return;
    }
    first = false;
    if (html) controller.enqueue(encoder.encode(html));
    for (const chunk of chunks) controller.enqueue(chunk);
  };
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      buffered.push(chunk);
      if (scheduled) return;
      scheduled = true;
      setTimeout(() => {
        scheduled = false;
        try {
          send(controller);
        } catch {
          // The response was cancelled (the visitor left): nothing more goes out.
        }
      }, 0);
    },
    flush(controller) {
      send(controller);
      const html = pending();
      if (html) controller.enqueue(encoder.encode(html));
    },
  });
}

const escapeAttribute = (value: string): string => value.replace(/[&"<>]/g, (character) => `&#${character.charCodeAt(0)};`);

/** What `<Hydrate>` inserts, as HTML: its scripts (their text is escaped for a script element, see `streamedScript`). */
function htmlOf(node: ReactNode, open: string): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map((each: ReactNode) => htmlOf(each, open)).join('');
  if (isValidElement(node)) {
    const { type, props } = node as ReactElement<{ dangerouslySetInnerHTML?: { __html: string }; children?: ReactNode }>;
    if (type === 'script' && props.dangerouslySetInnerHTML) return `${open}${props.dangerouslySetInnerHTML.__html}</script>`;
    if (type === Fragment) return htmlOf(props.children, open);
  }
  throw new Error('tactiql: hydrationStream() writes the scripts <Hydrate> sends, and was given something else to insert.');
}

/** The render through `hydrationStream()` each client served first (a client of every visitor, `shared: true`, aside). */
const servedBy = new WeakMap<Client, HtmlStreamScope>();

/**
 * On a server, inside `hydrationStream()`: a client serves one render (one request) only. A
 * client made once for every request (at module level, or kept between requests, per session
 * too) holds what an earlier visitor's render fetched, and its cache would answer this one
 * with it: refused, in development and production alike.
 */
export function claim(client: Client, scope: HtmlStreamScope, what: string): void {
  if (isSharedClient(client)) return;
  const first = servedBy.get(client);
  if (first === undefined) return void servedBy.set(client, scope);
  if (first === scope) return;
  if (!hydrates(client)) {
    throw new Error(
      `tactiql: ${what} renders with a urql client that already served another request's render (hydrationStream()): its cache ` +
        'holds that request\'s results and would answer this visitor with them. Make the client per request, where the request ' +
        'is handled: connect({ url, fetchOptions: { headers: { cookie } } }) from tactiql, given to <Hydrate api={api}>.',
    );
  }
  throw new Error(
    `tactiql: ${what} renders with a client that already served another request's render (hydrationStream()): its cache holds ` +
      'that request\'s results and would answer this visitor with them. It is made once for every request (at module level, or ' +
      'kept between requests, also per session). Make the api per request, where the request is handled: const api = connect({ ' +
      'url, fetchOptions: { headers: { cookie } } }), rendered with <Hydrate api={api}>; the browser gets what it fetched through ' +
      '<Hydrate>, so a client kept between requests saves nothing the page keeps. An api whose data is the same for every visitor ' +
      'says so: connect({ url, shared: true }).',
  );
}

let notedUnstreamed = false;

/**
 * Development, on a server: a component ran a query outside `hydrationStream()` (and outside
 * a framework's own way to insert HTML, Next.js's): nothing sends what it fetched, and nothing
 * tells this request's client from another's. Said once per process; not of a `mockClient()`.
 */
function noteUnstreamed(entry: string): void {
  if (notedUnstreamed || process.env.NODE_ENV === 'production') return;
  notedUnstreamed = true;
  console.warn(
    `tactiql: ${entry}() ran on a server outside hydrationStream(): nothing sends what it fetched to the browser, which asks ` +
      'again (and a <Later> part renders otherwise there until it has it: a hydration mismatch), and nothing keeps one ' +
      'request\'s client from serving another. Render through hydrationStream() from @tactiql/runtime/react: const html = ' +
      'hydrationStream(); const { pipe } = renderToPipeableStream(html.wrap(<Hydrate api={api}><App /></Hydrate>), { ' +
      'onShellReady() { pipe(html.into(res)); } }). renderToString cannot stream: it renders the fallbacks.',
  );
}

/** Tests: the note above may be said again. */
export function forgetUnstreamedNote(): void {
  notedUnstreamed = false;
}

/**
 * The client a component renders with on a server (see `useClient` in react.ts): claimed by
 * the render through `hydrationStream()` it is in, or noted when it is in none and no
 * framework inserts HTML (`insert`).
 */
export function serverClient(client: Client, scope: HtmlStreamScope | undefined, insert: InsertHTML | undefined, entry: string): void {
  if (scope) claim(client, scope, `${entry}()`);
  // A test's render of a mockClient() (a component test with renderToString) is no visitor's request.
  else if (!insert && !mockClients.has(client)) noteUnstreamed(entry);
}

/**
 * Whether this process ever made a `hydrationStream()`: until it does, `<Hydrate>` is
 * `HydrateNow`, read no context, and so may be called as a function outside a render, as a
 * server component is (a test that resolves a server tree itself).
 */
const streams: { used: boolean } = ((globalThis as Record<symbol, unknown>)[Symbol.for('tactiql.htmlStreamUsed')] ??= { used: false }) as { used: boolean };

/**
 * `<Hydrate api={api}>` from `@tactiql/runtime/react`. Inside `hydrationStream()` on a server
 * the boundary renders client components from the request's api itself, and the stream sends
 * all it fetched (its preloads too); elsewhere as `HydrateNow`.
 */
export function Hydrate<A extends { readonly client: Client }>(props: HydrateProps<A>): ReactNode {
  // In a browser, and in a server process with no hydrationStream(), the same in every render: no context to read.
  if (typeof window !== 'undefined' || !streams.used) return HydrateNow(props);
  const scope = useContext(HtmlStreamContext);
  if (!scope) return HydrateNow(props);
  const { api, url, directives, children } = props as HydrateProps & { directives?: DirectiveValues | false };
  // An api of every visitor's data (`shared: true`) serves every request; what one request fetched of it
  // cannot be told from another's, so nothing is sent: the browser asks for it.
  if (isSharedClient(api.client)) return createElement(Provider, { value: api.client }, children);
  claim(api.client, scope, '<Hydrate api>');
  // The tab the scripts are named for, as the browser's api names it: `stream` is the server's alone.
  const { config, ...payload } = takeHydration(api.client, url, directives);
  const { stream: _, ...browser } = config;
  return createElement(Provider, { value: api.client }, createElement(HydrateClient, { ...payload, config: browser, results: {}, children }));
}
