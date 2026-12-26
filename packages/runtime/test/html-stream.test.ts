/**
 * `hydrationStream()`: server rendering of your own with React, no server components. What
 * client components fetch goes out in a script ahead of each flush of HTML (never inside one),
 * through `<Hydrate>`'s way to insert HTML; and a client serves one request's render only. The
 * server half, without a DOM, as a server runs it. Every wait is for an event: a response is
 * held at the server until the test releases it.
 */
import { Client, fetchExchange } from '@urql/core';
import { createElement, Suspense, type ReactNode } from 'react';
import { renderToPipeableStream, renderToReadableStream } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connect, type CompiledDefinition } from '../src/client.ts';
import { forgetUnstreamedNote } from '../src/html-stream.ts';
import { Hydrate, hydrationStream, Provider, startQuery, type PipeDestination } from '../src/react.ts';
import { mockClientOf, resetHydration } from '../src/testing.ts';
import type { SchemaTable } from '../src/mock-client.ts';
import { SchemaModel, schemaTable } from '../../compiler/src/index.ts';
import { gate } from './optimistic.ts';
import { createServer } from './scenarios.ts';

afterEach(() => {
  resetHydration();
  vi.restoreAllMocks();
});

const definition: CompiledDefinition = {
  arity: 1,
  artifact: {
    kind: 'query',
    name: 'StreamTodosQuery',
    id: 'stream-todos',
    document: 'query StreamTodosQuery($limit: Int) { todos(limit: $limit) { __typename id text } }',
    typenames: ['Todo'],
  },
  variables: (limit) => [{ limit }, limit],
  read: (data) => (data as { todos: { text: string }[] }).todos,
};

function List({ limit }: { limit: number }) {
  const todos = startQuery(definition, limit) as { text: string }[];
  return createElement('p', { className: `list-${limit}` }, todos.map((todo) => todo.text).join(' '));
}

const boundary = (limit: number) =>
  createElement(Suspense, { key: limit, fallback: `loading ${limit}` }, createElement(List, { limit }));

const SCRIPT = '<script>(globalThis[Symbol.for("tactiql.streamed")]';

/** A destination as React's `pipe` takes it: what was written, with `|` where React flushed. */
function destination() {
  let text = '';
  const decoder = new TextDecoder();
  const listeners: Record<string, ((...args: never[]) => void)[]> = {};
  const ended = gate();
  const sink: PipeDestination & { text(): string; ended: Promise<void> } = {
    write(chunk) {
      text += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
      return true;
    },
    flush() {
      text += '|';
    },
    end() {
      ended.release();
    },
    on(event, listener) {
      (listeners[event] ??= []).push(listener);
    },
    text: () => text,
    ended: ended.promise,
  };
  return sink;
}

const until = async (check: () => boolean) => {
  while (!check()) await new Promise((resolve) => setTimeout(resolve, 1));
};

/** Each flush's text: the scripts at its start only, never in the middle of React's HTML. */
function expectScriptsAheadOfEachFlush(text: string) {
  for (const flush of text.split('|')) {
    let rest = flush;
    while (rest.startsWith(SCRIPT)) rest = rest.slice(rest.indexOf('</script>') + '</script>'.length);
    expect(rest).not.toContain(SCRIPT);
  }
}

describe('hydrationStream() on the server', () => {
  it("into(): a boundary's script goes ahead of the flush that completes its HTML, never inside a flush", async () => {
    const server = createServer();
    const held = gate();
    // The list of two waits at the server: its boundary completes in a later flush than the list of one.
    server.hold = (_request, variables) => (variables.limit === 2 ? held.promise : undefined);
    const api = connect({ url: 'http://localhost/graphql', fetch: server.fetch, preferGetMethod: false });
    const html = hydrationStream();
    const sink = destination();
    const { pipe } = renderToPipeableStream(
      html.wrap(
        createElement(Hydrate, {
          api,
          url: '/graphql',
          children: createElement('main', null, boundary(1), boundary(2)),
        } as never),
      ),
      { onShellReady: () => void pipe(html.into(sink) as never) },
    );
    await until(() => sink.text().includes('class="list-1"'));
    // The list of one is in, with its script; nothing of the list of two yet.
    expect(sink.text()).toContain('loading 2');
    expect(sink.text()).not.toContain('class="list-2"');
    const before = sink.text();
    expect(before.indexOf(SCRIPT)).toBeGreaterThan(-1);
    expect(before.indexOf(SCRIPT)).toBeLessThan(before.indexOf('class="list-1"'));
    expect(before).not.toContain('\\"t2\\"');
    held.release();
    await sink.ended;
    const text = sink.text();
    // The script with the list of two (its "t2") comes before the HTML of its boundary.
    const script = text.indexOf('\\"text\\":\\"t2\\"');
    expect(script).toBeGreaterThan(before.length);
    expect(script).toBeLessThan(text.indexOf('class="list-2"'));
    expectScriptsAheadOfEachFlush(text);
    expect(server.requests).toHaveLength(2);
  });

  it("into(): React renders the document: the shell's scripts go in its <head>", async () => {
    const server = createServer();
    const api = connect({ url: 'http://localhost/graphql', fetch: server.fetch, preferGetMethod: false });
    await api.preload(definition, 3);
    const html = hydrationStream();
    const sink = destination();
    const page = createElement(
      'html',
      null,
      createElement('head', null, createElement('title', null, 'todos')),
      createElement(
        'body',
        null,
        createElement(Hydrate, { api, url: '/graphql', children: createElement(List, { limit: 3 }) } as never),
      ),
    );
    const { pipe } = renderToPipeableStream(html.wrap(page), {
      onShellReady: () => void pipe(html.into(sink) as never),
    });
    await sink.ended;
    const text = sink.text();
    expect(text.startsWith('<!DOCTYPE html>')).toBe(true);
    const script = text.indexOf(SCRIPT);
    expect(script).toBeGreaterThan(text.indexOf('<head>'));
    expect(script).toBeLessThan(text.indexOf('</head>'));
    expect(text.slice(script)).toContain('\\"text\\":\\"t3\\"');
    // Preloaded: the render asked nothing more.
    expect(server.requests).toHaveLength(1);
  });

  it("into(): the shell's scripts go in the document's <head> wherever React's buffer cuts its </head>", async () => {
    const server = createServer();
    const page = (padding: number, api: ReturnType<typeof connect>) =>
      createElement(
        'html',
        null,
        createElement(
          'head',
          null,
          ...Array.from({ length: 4 }, (_, at) =>
            createElement('meta', { key: at, name: `m${at}`, content: 'x'.repeat(at ? 900 : padding) }),
          ),
        ),
        createElement(
          'body',
          null,
          createElement(Hydrate, { api, url: '/graphql', children: createElement(List, { limit: 3 }) } as never),
        ),
      );
    let cut = 0;
    const misplaced: number[] = [];
    const render = async (padding: number) => {
      const api = connect({ url: 'http://localhost/graphql', fetch: server.fetch, preferGetMethod: false });
      await api.preload(definition, 3);
      const html = hydrationStream();
      const sink = destination();
      const whole = html.into(sink);
      let before = '';
      const watched = new Proxy(whole, {
        get: (target, key) =>
          key === 'write'
            ? (chunk: Uint8Array) => {
                const text = new TextDecoder().decode(chunk);
                if (/<(\/(h(e(ad?)?)?)?)?$/.test(before.slice(-6)) && /^(\/?h?e?a?d?>)/.test(text)) cut++;
                before = text;
                return target.write(chunk);
              }
            : (Reflect.get(target, key, target) as unknown),
      });
      const { pipe } = renderToPipeableStream(html.wrap(page(padding, api)), {
        onShellReady: () => void pipe(watched as never),
      });
      await sink.ended;
      const text = sink.text();
      const script = text.indexOf(SCRIPT);
      if (script === -1 || script > text.indexOf('</head>') || text.split('</head>').length !== 2)
        misplaced.push(padding);
    };
    // Every place of `</head>` near the end of React's first buffer (4096 bytes), byte by byte.
    for (let padding = 1080; padding < 1280; padding++) await render(padding);
    expect(misplaced).toEqual([]);
    // Six of them are cut inside it.
    expect(cut).toBe(6);
  });

  it('into(): a document that ends in the start of a </head> loses nothing of it', () => {
    const sink = destination();
    const into = hydrationStream().into(sink);
    into.write('<!DOCTYPE html><html><head><title>a</title></he' as never);
    into.flush!();
    into.write('ad><body></body></html>' as never);
    into.end();
    expect(sink.text().replaceAll('|', '')).toBe(
      '<!DOCTYPE html><html><head><title>a</title></head><body></body></html>',
    );
  });

  it('transform: the same order through renderToReadableStream', async () => {
    const server = createServer();
    const held = gate();
    server.hold = (_request, variables) => (variables.limit === 2 ? held.promise : undefined);
    const api = connect({ url: 'http://localhost/graphql', fetch: server.fetch, preferGetMethod: false });
    const html = hydrationStream();
    const stream = await renderToReadableStream(
      html.wrap(
        createElement(Hydrate, {
          api,
          url: '/graphql',
          children: createElement('main', null, boundary(1), boundary(2)),
        } as never),
      ),
    );
    const reader = stream.pipeThrough(html.transform).getReader();
    const decoder = new TextDecoder();
    const reads: string[] = [];
    const reading = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        reads.push(decoder.decode(value, { stream: true }));
      }
    })();
    await until(() => reads.join('').includes('class="list-1"'));
    expect(reads.join('')).not.toContain('class="list-2"');
    held.release();
    await reading;
    const text = reads.join('');
    expect(text.indexOf(SCRIPT)).toBeLessThan(text.indexOf('class="list-1"'));
    const script = text.indexOf('\\"text\\":\\"t2\\"');
    expect(script).toBeGreaterThan(-1);
    expect(script).toBeLessThan(text.indexOf('class="list-2"'));
    expect(server.requests).toHaveLength(2);
  });

  it('a text that would end the script (</script>, U+2028) goes out escaped', async () => {
    const server = createServer(1);
    server.todos[0]!.text = '</script><script>alert(1)</script>\u2028';
    const api = connect({ url: 'http://localhost/graphql', fetch: server.fetch, preferGetMethod: false });
    const html = hydrationStream({ nonce: 'abc"<' });
    const sink = destination();
    const { pipe } = renderToPipeableStream(
      html.wrap(createElement(Hydrate, { api, url: '/graphql', children: boundary(1) } as never)),
      {
        onAllReady: () => void pipe(html.into(sink) as never),
      },
    );
    await sink.ended;
    const text = sink.text();
    const open = '<script nonce="abc&#34;&#60;">';
    expect(text).toContain(open);
    const script = text.slice(text.indexOf(open) + open.length, text.indexOf('</script>', text.indexOf(open)));
    expect(script).toContain('\\u003c/script\\u003e');
    expect(script).toContain('\\u2028');
    expect(script).not.toContain('\u2028');
    expect(script).not.toContain('<');
  });
});

describe("one client, one request's render", () => {
  /** One request: its HTML, and what React reported. */
  function request(tree: ReactNode): Promise<{ html: string; errors: string[]; shellError?: string }> {
    return new Promise((resolve) => {
      const html = hydrationStream();
      const sink = destination();
      const errors: string[] = [];
      const { pipe } = renderToPipeableStream(html.wrap(tree), {
        onAllReady: () => void pipe(html.into(sink) as never),
        onShellError: (error) => resolve({ html: '', errors, shellError: (error as Error).message }),
        onError: (error) => void errors.push((error as Error).message),
      });
      void sink.ended.then(() => resolve({ html: sink.text(), errors }));
    });
  }

  it("a client made once for every request: the second request's render throws in the boundary, with none of the first's data", async () => {
    const server = createServer();
    const once = connect({ url: 'http://localhost/graphql', fetch: server.fetch, preferGetMethod: false });
    const tree = () => createElement(Provider, { value: once.client }, boundary(2));
    const first = await request(tree());
    expect(first.html).toContain('t1 t2');
    expect(first.errors).toEqual([]);
    server.revise(' (second visitor)');
    const second = await request(tree());
    expect(second.errors).toHaveLength(1);
    expect(second.errors[0]).toContain(
      "startQuery() renders with a client that already served another request's render",
    );
    expect(second.errors[0]).toContain('shared: true');
    // The boundary went to the browser to render (its fallback), with nothing of the first request.
    expect(second.html).toContain('loading 2');
    expect(second.html).not.toContain('t1');
    expect(server.requests).toHaveLength(1);
  });

  it('above every boundary: the shell fails (the server answers with an error page)', async () => {
    const server = createServer();
    const once = connect({ url: 'http://localhost/graphql', fetch: server.fetch, preferGetMethod: false });
    await once.preload(definition, 1);
    const tree = () => createElement(Provider, { value: once.client }, createElement(List, { limit: 1 }));
    expect((await request(tree())).html).toContain('t1');
    const second = await request(tree());
    expect(second.shellError).toContain("already served another request's render");
  });

  it("<Hydrate> given an api of every request: the second request's render throws", async () => {
    const server = createServer();
    const once = connect({ url: 'http://localhost/graphql', fetch: server.fetch, preferGetMethod: false });
    const tree = () => createElement(Hydrate, { api: once, url: '/graphql', children: boundary(1) } as never);
    expect((await request(tree())).html).toContain('t1');
    const second = await request(tree());
    expect(second.shellError).toContain(
      "<Hydrate api> renders with a client that already served another request's render",
    );
  });

  it("a urql client of the app's own: refused the same, told to make it per request", async () => {
    const server = createServer();
    const own = new Client({
      url: 'http://localhost/graphql',
      exchanges: [fetchExchange],
      fetch: server.fetch,
      preferGetMethod: false,
    });
    const tree = () => createElement(Provider, { value: own }, boundary(1));
    expect((await request(tree())).errors).toEqual([]);
    const second = await request(tree());
    expect(second.errors[0]).toContain("renders with a urql client that already served another request's render");
    expect(second.errors[0]).not.toContain('shared: true');
  });

  it('connect({ shared: true }), the same for every visitor: renders in every request, and sends nothing (nothing tells whose it is)', async () => {
    const server = createServer();
    const shared = connect({
      url: 'http://localhost/graphql',
      fetch: server.fetch,
      preferGetMethod: false,
      shared: true,
    });
    const tree = () => createElement(Hydrate, { api: shared, url: '/graphql', children: boundary(1) } as never);
    const first = await request(tree());
    const second = await request(tree());
    expect(first.errors).toEqual([]);
    expect(second.errors).toEqual([]);
    expect(second.html).toContain('class="list-1"');
    expect(first.html + second.html).not.toContain(SCRIPT);
  });

  it('one api per request: two visitors at once, each page with its own data', async () => {
    const ada = createServer();
    ada.revise(' ada');
    const grace = createServer();
    grace.revise(' grace');
    const held = gate();
    ada.hold = () => held.promise;
    const page = (server: ReturnType<typeof createServer>) =>
      createElement(Hydrate, {
        api: connect({ url: 'http://localhost/graphql', fetch: server.fetch, preferGetMethod: false }),
        url: '/graphql',
        children: boundary(1),
      } as never);
    const first = request(page(ada));
    const second = await request(page(grace));
    held.release();
    const done = await first;
    // (With the space each server writes before its name: a request's id is random letters, and can spell one.)
    expect(done.html).toContain('t1 ada');
    expect(done.html).not.toContain(' grace');
    expect(second.html).toContain('t1 grace');
    expect(second.html).not.toContain(' ada');
  });
});

describe('outside hydrationStream()', () => {
  it('development: a query on a server outside it is said once, pointing at hydrationStream()', async () => {
    forgetUnstreamedNote();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const server = createServer();
    const render = () =>
      new Promise<void>((resolve, reject) => {
        const api = connect({ url: 'http://localhost/graphql', fetch: server.fetch, preferGetMethod: false });
        const sink = destination();
        const { pipe } = renderToPipeableStream(createElement(Provider, { value: api.client }, boundary(1)), {
          onAllReady: () => void pipe(sink as never),
          onError: reject,
        });
        void sink.ended.then(resolve);
      });
    await render();
    await render();
    const said = warn.mock.calls
      .map(([message]) => String(message))
      .filter((message) => message.includes('outside hydrationStream()'));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('startQuery() ran on a server outside hydrationStream()');
  });

  it("a test's mockClient() rendered on a server (a component test) is no visitor's request: not said", async () => {
    forgetUnstreamedNote();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const table = schemaTable(
      SchemaModel.fromSDL('type Query { todos(limit: Int): [Todo!]! } type Todo { id: ID! text: String! }'),
    ) as SchemaTable;
    const client = mockClientOf(table, { query: { todos: () => [{ id: 't1', text: 'mocked' }] } });
    const sink = destination();
    const { pipe } = renderToPipeableStream(createElement(Provider, { value: client }, boundary(1)), {
      onAllReady: () => void pipe(sink as never),
    });
    await sink.ended;
    expect(sink.text()).toContain('mocked');
    expect(
      warn.mock.calls
        .map(([message]) => String(message))
        .filter((message) => message.includes('outside hydrationStream()')),
    ).toEqual([]);
  });
});
