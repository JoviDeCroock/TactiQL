/**
 * A `{ previous }` feed on a server that streams (`connect({ stream: true })`), compiled by the
 * tactiql compiler: one definition whose rows read a part (`<Later>` in its rows) and one whose
 * rows do not. What the first answer of page one holds, and what is sent when an earlier page is
 * asked between page one's first part and the rest; and what the HTML pass of a component that
 * starts such a feed flushes. Runs without a DOM, as a server does.
 */
import { PassThrough } from 'node:stream';
import { cacheExchange, fetchExchange } from '@urql/core';
import { createElement, Suspense } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { rmSync } from 'node:fs';
import { compileLimit } from '../../../vitest.shared.ts';
import { connect } from '../src/client.ts';
import { Provider } from '../src/react.ts';
import { HydrateClient } from '../src/hydrate-client.ts';
import { resetHydration } from '../src/testing.ts';
import type { BrowserClientConfig } from '../src/hydration.ts';
import { createDeferServer, gate, sdl } from './incremental.ts';
import { build, scratch } from './compiled-project.ts';
import { until } from './scenarios.ts';

afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(resetHydration);

/** The framework's way to insert HTML: one per request, in a context, as Next.js gives it (`ServerInsertedHTMLContext`). */
vi.mock('@tactiql/runtime/insert-html', async () => {
  const { createContext, useContext } = await import('react');
  const Inserting = createContext<((render: () => unknown) => void) | undefined>(undefined);
  return { Inserting, useInsertHTML: () => useContext(Inserting) };
});
// @ts-expect-error: only the mock above has it.
const { Inserting } = (await import('@tactiql/runtime/insert-html')) as {
  Inserting: import('react').Context<((render: () => unknown) => void) | undefined>;
};
const config: BrowserClientConfig = { url: '/graphql', serverUrl: 'http://localhost/graphql', preferGetMethod: false };

const feeds = `import { definePages, Later, startPages, type Todo } from './graphql';

export const history = definePages(
  (query, before: string | null = null) => query.todoHistory({ last: 1, before }),
  { previous: (page) => (page.pageInfo.hasPreviousPage ? page.pageInfo.startCursor : null) },
);

export const historyLater = definePages(
  (query, before: string | null = null) => query.todoHistory({ last: 1, before }),
  { previous: (page) => (page.pageInfo.hasPreviousPage ? page.pageInfo.startCursor : null) },
);

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 5 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

function Row({ todo }: { todo: Todo }) {
  return <li>{todo.text}:<Later pending="…" fallback={(error: Error) => <b>failed: {error.message}</b>}><Comments todo={todo} /></Later></li>;
}

export function Inside() {
  const feed = startPages(historyLater);
  return (
    <div>
      {feed.hasPrevious ? <button onClick={() => void feed.loadPrevious()}>earlier</button> : 'start'}
      <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <Row key={edge.node.id} todo={edge.node} />)}</ul>
    </div>
  );
}

export function Forward() {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 1, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return (
    <div>
      <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <Row key={edge.node.id} todo={edge.node} />)}</ul>
      {feed.hasMore ? <button onClick={() => void feed.loadMore()}>more</button> : 'end'}
    </div>
  );
}

export function Outside() {
  const feed = startPages(history);
  return (
    <div>
      {feed.hasPrevious ? <button onClick={() => void feed.loadPrevious()}>earlier</button> : 'start'}
      <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.text}</li>)}</ul>
    </div>
  );
}
`;

type Page = {
  edges: { cursor: string; node: { id: string; text: string; comments?: { body: string }[] } }[];
  pageInfo: { hasPreviousPage: boolean; startCursor: string | null };
};

let built: Awaited<ReturnType<typeof build>>;
beforeAll(async () => {
  built = await build('previous-stream', 'react', sdl, { 'feeds.tsx': feeds }, 'feeds.tsx');
}, compileLimit(2));

const streaming = (server: ReturnType<typeof createDeferServer>) =>
  connect({
    url: 'http://localhost/graphql',
    fetch: server.fetch,
    preferGetMethod: false,
    exchanges: [cacheExchange, fetchExchange],
    stream: true,
  });

/** The comments of a todo as they are now (the compiler's alias of the field), without the development check of a part not come. */
const commentsOf = (node: Page['edges'][number]['node']) => {
  const fields = JSON.parse(JSON.stringify(node)) as Record<string, unknown>;
  const key = Object.keys(fields).find((name) => name.startsWith('comments'));
  return key ? (fields[key] as { body: string }[]).map((comment) => comment.body) : undefined;
};

describe('a { previous } feed on a server that streams', () => {
  it('what the compiler hands the runtime: the part in the pages operation of the definition whose rows read it, none in the other', () => {
    const parts = (name: string) =>
      JSON.parse(
        new RegExp(`const \\$tactiql_${name} = (\\{.*?\\});(?:const|\\s*import)`).exec(
          built.compiled['feeds.tsx']!,
        )?.[1] ?? '{}',
      ).parts;
    expect(parts('feeds_historyLaterPagesQuery')).toEqual([
      expect.objectContaining({
        label: expect.any(String),
        path: [expect.stringMatching(/^todoHistory_/), 'edges', '*', 'node'],
      }),
    ]);
    expect(parts('feeds_historyPagesQuery')).toBeUndefined();
  });

  it(
    'rows with <Later>: page one answers with its first part (rows, cursors, hasPreviousPage); the earlier page asked before the rest is one request, page one is not asked again',
    async () => {
      const server = createDeferServer();
      const held = [gate(), gate()];
      server.hold = (request) => held[request]?.promise;
      const pages = streaming(server).pages(built.exports.historyLater)[Symbol.asyncIterator]();
      const one = (await pages.next()).value as Page;
      // The first part: the rows and the page info, not the part's comments.
      expect(server.payloads[0]).toHaveLength(1);
      expect(one.edges.map((edge) => edge.node.text)).toEqual(['second']);
      expect(one.pageInfo).toMatchObject({ hasPreviousPage: true, startCursor: 't2' });
      expect(commentsOf(one.edges[0]!.node)).toBeUndefined();
      // The earlier page, asked while page one's rest is still on its way.
      const asked = pages.next();
      await until(() => expect(server.requests).toHaveLength(2));
      expect(server.payloads[0]).toHaveLength(1);
      const two = (await asked).value as Page;
      expect(two.edges.map((edge) => edge.node.text)).toEqual(['first']);
      expect(two.pageInfo.hasPreviousPage).toBe(false);
      held[0]!.release();
      held[1]!.release();
      await until(() => expect(commentsOf(one.edges[0]!.node)).toEqual(['hi', 'yo']));
      await until(() => expect(commentsOf(two.edges[0]!.node)).toEqual(['hello']));
      expect((await pages.next()).done).toBe(true);
      expect(server.requests.map((request) => [request.operation, request.variables])).toEqual([
        ['feeds_historyLaterPagesQuery', { before: null }],
        ['feeds_historyLaterPagesQuery', { before: 't2' }],
      ]);
    },
    compileLimit(1),
  );

  it(
    'rows without <Later>: page one is the complete answer; one request a page',
    async () => {
      const server = createDeferServer();
      const pages = streaming(server).pages(built.exports.history)[Symbol.asyncIterator]();
      const one = (await pages.next()).value as Page;
      expect(server.payloads[0]).toHaveLength(1);
      expect(one.edges.map((edge) => edge.node.text)).toEqual(['second']);
      const two = (await pages.next()).value as Page;
      expect(two.edges.map((edge) => edge.node.text)).toEqual(['first']);
      expect((await pages.next()).done).toBe(true);
      expect(server.requests.map((request) => [request.operation, request.variables])).toEqual([
        ['feeds_historyPagesQuery', { before: null }],
        ['feeds_historyPagesQuery', { before: 't2' }],
      ]);
    },
    compileLimit(1),
  );

  // Today a feed's page one in the HTML pass waits for the complete response, a forward feed's as
  // a { previous } one's: the shell is not flushed with the first part and pending, as a query's is
  // (later-server.test.ts). One request either way.
  it.each([
    [
      'a { previous } feed',
      'Inside',
      'feeds_historyLaterPagesQuery',
      { before: null },
      'second',
      '<li>hi</li><li>yo</li>',
    ],
    ['a forward feed', 'Forward', 'feeds_Forward_feedPagesQuery', { after: null }, 'first', '<li>hello</li>'],
  ] as const)(
    'the HTML pass of %s whose rows have <Later>: nothing is flushed before page one is complete; one request',
    async (_name, component, operation, variables, text, comments) => {
      const server = createDeferServer();
      const held = gate();
      server.hold = () => held.promise;
      const page = createElement(
        HydrateClient,
        { config, results: {}, sentAt: Date.now() },
        createElement(Suspense, { fallback: 'loading' }, createElement(built.exports[component])),
      );
      const { flushes, done } = streamRequest(
        createElement(
          Inserting.Provider,
          { value: () => {} },
          createElement(Provider, { value: streaming(server).client }, page),
        ),
      );
      await until(() => expect(server.payloads[0]).toHaveLength(1));
      // The first part came: a query's shell would be out now.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(flushes).toEqual([]);
      held.release();
      await done;
      expect(flushes).toHaveLength(1);
      expect(flushes[0]).toContain(text);
      expect(flushes[0]).toContain(comments);
      expect(server.requests.map((request) => [request.operation, request.variables])).toEqual([
        [operation, variables],
      ]);
    },
    compileLimit(1),
  );
});

/** Renders a tree as one request of a server whose renderer streams: the HTML of each flush React makes; `flushed(n)` once there are n, `done` once it ended. */
function streamRequest(tree: Parameters<typeof renderToPipeableStream>[0]) {
  const flushes: string[] = [];
  const waiting = new Set<() => void>();
  let html = '';
  const sink = new PassThrough();
  sink.setEncoding('utf8');
  sink.on('data', (text: string) => (html += text));
  const flush = () => {
    if (!html) return;
    flushes.push(html);
    html = '';
    for (const check of [...waiting]) check();
  };
  Object.assign(sink, { flush });
  const done = new Promise<void>((resolve, reject) => {
    sink.on('end', () => (flush(), resolve()));
    sink.on('error', reject);
    const stream = renderToPipeableStream(tree, {
      onShellReady: () => void stream.pipe(sink),
      onShellError: reject,
      onError: reject,
    });
  });
  const flushed = (count: number) =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (flushes.length < count) return;
        waiting.delete(check);
        resolve();
      };
      waiting.add(check);
      check();
    });
  return { flushes, flushed, done };
}
