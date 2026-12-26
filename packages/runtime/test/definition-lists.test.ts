/**
 * Inserting into a list a definition returns: `insert: { into: timeline }` where
 * `timeline = startQuery(timelineQuery, id)` (the definition reads it with `?.` and falls
 * back with `?? []`), a member of what a definition returns (`data.inbox`), a list behind
 * `!` whose object has no key fields, and the live form (`into: conversation.data.value!`).
 * Compiled by the tactiql compiler on both backends and run on React and Preact against an
 * in-process GraphQL server, with urql's document cache and with Graphcache: the new object
 * shows while the mutation runs, the server's answer after it, and nothing of it when the
 * server refuses. The compiler checks the value against what the list's readers read
 * (TACTIQL1129) and says why a list made in the code is refused (TACTIQL1127).
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Window } from 'happy-dom';
import { buildSchema, graphql } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { Compiler, resolveConfig, type BackendName, type Diagnostic } from '../../compiler/src/index.ts';
import { fixtureTsconfig } from './compiled-project.ts';
import { until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { effect } = await import('@preact/signals-core');

const here = dirname(fileURLToPath(import.meta.url));
const sources = join(here, '..', 'src');
const scratch = join(here, '.scratch', `definition-lists-${process.pid}`);

const SDL = `
type Query { ticket(id: ID!): Ticket inbox(limit: Int): [Message!]! board(name: String!): Board }
type Ticket { id: ID! subject: String! timeline(first: Int): [Message!]! }
type Board { name: String! messages: [Message!]! }
type Message { id: ID! body: String! author: String! }
type Mutation { reply(ticket: ID!, body: String!): Message! }
`;
const schema = buildSchema(SDL);

/** The client of the live form: urql over the server the test installs, with the cache exchange it sets. */
const CLIENT = `import { Client, cacheExchange, fetchExchange, type Exchange } from '@urql/core';
const g = globalThis as unknown as { __tactiqlExchange?: Exchange; __tactiqlFetch: typeof fetch };
export const client = new Client({
  url: 'http://localhost/graphql',
  exchanges: [g.__tactiqlExchange ?? cacheExchange, fetchExchange],
  preferGetMethod: false,
  fetch: (...args) => g.__tactiqlFetch(...args),
});
`;

const FILES: Record<string, string> = {
  'client.ts': CLIENT,
  'queries.ts': `import { defineQuery } from './graphql';

// A ticket's conversation: read with ?. and, without a ticket, none.
export const timelineQuery = defineQuery((query, id: string) => query.ticket({ id })?.timeline({ first: 100 }) ?? []);
// An object of several lists: the inbox (a list of the root) is one member.
export const pageQuery = defineQuery((query, limit: number) => ({ inbox: query.inbox({ limit }), ticket: query.ticket({ id: 't1' }) }));
// Behind !, of an object with no key fields.
export const boardQuery = defineQuery((query, name: string) => query.board({ name })!.messages);
`,
  'Lists.tsx': `import { startMutation, startQuery, temporaryId } from './graphql';
import { boardQuery, pageQuery, timelineQuery } from './queries';

export function Timeline({ id }: { id: string }) {
  const timeline = startQuery(timelineQuery, id);
  const mutation = startMutation();
  const send = () => mutation.reply({ ticket: id, body: 'new' }, { insert: { into: timeline, value: { id: temporaryId(), body: 'new', author: 'me' }, at: 'end' } }).catch(() => {});
  return (
    <div>
      <ul>{timeline.map((message) => <li key={message.id}>{message.body}/{message.author}</li>)}</ul>
      <button id="send" onClick={() => void send()}>send</button>
    </div>
  );
}

export function Inbox() {
  const data = startQuery(pageQuery, 10);
  const mutation = startMutation();
  const send = () => mutation.reply({ ticket: 't1', body: 'new' }, { insert: { into: data.inbox, value: { id: temporaryId(), body: 'new', author: 'me' } } }).catch(() => {});
  return (
    <div>
      <h1>{data.ticket?.subject}</h1>
      <ul>{data.inbox.map((message) => <li key={message.id}>{message.body}</li>)}</ul>
      <button id="send" onClick={() => void send()}>send</button>
    </div>
  );
}

export function Board({ name }: { name: string }) {
  const messages = startQuery(boardQuery, name);
  const mutation = startMutation();
  const send = () => mutation.reply({ ticket: 't1', body: 'new' }, { insert: { into: messages, value: { id: temporaryId(), body: 'new', author: 'me' } } }).catch(() => {});
  return (
    <div>
      <ul>{messages.map((message) => <li key={message.id}>{message.body}</li>)}</ul>
      <button id="send" onClick={() => void send()}>send</button>
    </div>
  );
}
`,
  // The live form: the conversation as signals, a reply inserted into it.
  'live.ts': `import { signal } from '@preact/signals';
import { client } from './client';
import { connect, temporaryId } from './graphql';
import { timelineQuery } from './queries';

const api = connect(client);
export const ticketId = signal('t1');
export const conversation = api.live(timelineQuery, ticketId);

export function bodies() {
  return conversation.data.value?.map((message) => \`\${message.body}/\${message.author}\`) ?? [];
}
export function send(body: string) {
  return api.mutation.reply({ ticket: ticketId.peek(), body }, { insert: { into: conversation.data.value!, value: { id: temporaryId(), body, author: 'me' }, at: 'end' } });
}
`,
  // Mistakes: a value without what the list's readers read; a copy made in the code.
  'Errors.tsx': `import { startMutation, startQuery, temporaryId } from './graphql';
import { timelineQuery } from './queries';

export function Errors({ id }: { id: string }) {
  const timeline = startQuery(timelineQuery, id);
  const mutation = startMutation();
  const lacking = () => mutation.reply({ ticket: id, body: 'x' }, { insert: { into: timeline, value: { id: temporaryId(), body: 'x' } } });
  const copied = () => mutation.reply({ ticket: id, body: 'x' }, { insert: { into: timeline.filter((message) => message.author !== 'me'), value: { id: temporaryId(), body: 'x', author: 'me' } } });
  return <button onClick={() => void lacking().then(copied)}>{timeline.length}</button>;
}
`,
};

/** Compiled once per backend; each view library loads the modules with its own runtime entry and JSX. */
async function compile(backend: BackendName) {
  const root = join(scratch, backend);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'schema.graphql'), SDL);
  writeFileSync(join(root, 'tsconfig.json'), fixtureTsconfig('react'));
  for (const [file, text] of Object.entries(FILES)) writeFileSync(join(root, 'src', file), text);
  const config = resolveConfig({
    root,
    schema: 'schema.graphql',
    backend,
    runtime: '@tactiql/runtime/react',
    signals: true,
  });
  const compiler = await Compiler.create(config);
  const diagnostics: Diagnostic[] = compiler.check().diagnostics;
  const code = new Map<string, string>();
  for (const file of ['graphql.ts', ...Object.keys(FILES)]) {
    const path = join(root, 'src', file);
    code.set(
      file,
      (file === 'graphql.ts' ? undefined : compiler.transform(path, undefined, { verify: true })?.code) ??
        readFileSync(path, 'utf8'),
    );
  }
  compiler.close();
  let copies = 0;
  /** A new copy of the modules for a view library, written where the test imports them from: its live queries start from nothing. */
  const write = (view: 'react' | 'preact') => {
    const out = join(root, `${view}-${++copies}`);
    mkdirSync(out, { recursive: true });
    for (const [file, text] of code) {
      const resolved = text.replace(
        /(["'])@tactiql\/runtime(?:\/(\w+))?\1/g,
        (_match, quote: string, entry: string | undefined) =>
          `${quote}${join(sources, `${entry === 'react' ? view : (entry ?? 'index')}.ts`)}${quote}`,
      );
      writeFileSync(join(out, file), (file.endsWith('.tsx') ? `/** @jsxImportSource ${view} */\n` : '') + resolved);
    }
    return async <T>(entry: string) => (await import(pathToFileURL(join(out, entry)).href)) as T;
  };
  return { diagnostics, code, write };
}

interface Message {
  id: string;
  body: string;
  author: string;
}

/** A server of one ticket with two messages, an inbox and a board; it can hold or fail requests. */
async function server(cache: 'document cache' | 'Graphcache') {
  const { Client, cacheExchange, fetchExchange } = await import('@urql/core');
  const timeline: Message[] = [
    { id: 'm1', body: 'hello', author: 'ann' },
    { id: 'm2', body: 'hi', author: 'bob' },
  ];
  const control = { fail: false, hold: undefined as Promise<void> | undefined };
  let ids = 2;
  const rootValue = {
    ticket: ({ id }: { id: string }) =>
      id === 't1'
        ? { id, subject: 'Printer', timeline: ({ first }: { first?: number }) => timeline.slice(0, first ?? 100) }
        : null,
    inbox: ({ limit }: { limit?: number }) => timeline.slice(0, limit ?? 100),
    board: ({ name }: { name: string }) => ({ name, messages: timeline }),
    reply: ({ body }: { body: string }) => {
      const message = { id: `m${++ids}`, body: `${body}!`, author: 'me' };
      timeline.push(message);
      return message;
    },
  };
  const fetch = async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body)) as { query: string; variables?: Record<string, unknown> };
    if (control.hold && /^mutation/.test(body.query.trimStart())) await control.hold;
    if (control.fail && /^mutation/.test(body.query.trimStart()))
      return Response.json({ errors: [{ message: 'Refused' }] });
    return Response.json(await graphql({ schema, source: body.query, variableValues: body.variables, rootValue }));
  };
  const exchange = cache === 'Graphcache' ? graphcache({ keys: { Board: () => null } }) : cacheExchange;
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: [exchange, fetchExchange],
    preferGetMethod: false,
    fetch: fetch as never,
  });
  const g = globalThis as unknown as { __tactiqlExchange?: unknown; __tactiqlFetch: unknown };
  g.__tactiqlExchange = cache === 'Graphcache' ? graphcache({ keys: { Board: () => null } }) : undefined;
  g.__tactiqlFetch = fetch;
  /** Holds the mutation until `release()`. */
  const hold = () => {
    let release!: () => void;
    control.hold = new Promise<void>((resolve) => (release = resolve));
    return () => {
      control.hold = undefined;
      release();
    };
  };
  return { client, control, hold };
}

type Create = (type: unknown, props?: object | null, ...children: unknown[]) => unknown;
interface Screen {
  text(): string;
  click(selector: string): Promise<void>;
  unmount(): Promise<void>;
}

/** Renders with React or Preact, under a Provider and a Suspense boundary. */
async function views(
  view: 'react' | 'preact',
): Promise<(client: unknown, tree: (h: Create) => unknown) => Promise<Screen>> {
  if (view === 'react') {
    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { Provider } = await import('../src/react.ts');
    return async (client, tree) => {
      const container = window.document.createElement('div') as unknown as HTMLElement;
      const root = createRoot(container);
      await React.act(async () =>
        root.render(
          React.createElement(
            Provider,
            { value: client as never },
            React.createElement(
              React.Suspense,
              { fallback: React.createElement('p', null, 'Loading') },
              tree(React.createElement as Create) as never,
            ),
          ),
        ),
      );
      return {
        text: () => container.textContent ?? '',
        click: (selector: string) =>
          React.act(async () => (container.querySelector(selector) as unknown as { click(): void }).click()),
        unmount: () => React.act(async () => root.unmount()),
      };
    };
  }
  const { h, render } = await import('preact');
  const { act } = await import('preact/test-utils');
  const { Suspense } = await import('preact/compat');
  const { Provider } = await import('../src/preact.ts');
  return async (client, tree) => {
    const container = window.document.createElement('div');
    await act(() =>
      render(
        h(
          Provider as never,
          { value: client },
          h(Suspense as never, { fallback: h('p', null, 'Loading') }, tree(h as Create) as never),
        ),
        container as never,
      ),
    );
    return {
      text: () => container.textContent ?? '',
      click: async (selector: string) =>
        void (await act(() => (container.querySelector(selector) as unknown as { click(): void }).click())),
      unmount: async () => void (await act(() => render(null, container as never))),
    };
  };
}

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe.each<BackendName>(['typescript', 'tsrs'])(
  'inserting into a list a definition returns, compiled (%s)',
  (backend) => {
    let built: Awaited<ReturnType<typeof compile>>;
    beforeAll(async () => {
      built = await compile(backend);
    }, compileLimit(30));

    it("checks the value against what the list's readers read, and says why a copy made in the code is refused", () => {
      const errors = built.diagnostics
        .filter((diagnostic) => diagnostic.file.endsWith('/Errors.tsx'))
        .sort((a, b) => a.line - b.line);
      expect(errors.map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`)).toEqual([
        '7 TACTIQL1129',
        '8 TACTIQL1127',
      ]);
      // Read by a reader of the definition's list (here the copy's filter): checked against every one.
      expect(errors[0]!.message).toContain(
        'The value reply() inserts into timeline has no "author", which Errors_timelineQuery (Errors.tsx:8) reads on each Message of that list',
      );
      expect(errors[1]!.message).toContain(
        'no definition returns it as it is (a list made in the code, like feed.pages.flatMap(...), a filtered or sorted copy',
      );
      expect(errors[1]!.message).toContain(
        'or a list a definition returns, as startQuery(), api.live() or a member of what they return hand it out (into: timeline',
      );
      expect(
        built.diagnostics
          .filter((diagnostic) => !diagnostic.file.endsWith('/Errors.tsx'))
          .map(
            (diagnostic) =>
              `${diagnostic.file.split('/').pop()}:${diagnostic.line} ${diagnostic.code} ${diagnostic.message}`,
          ),
      ).toEqual([]);
      // The list as it was handed out, for the runtime to find where it shows.
      expect(built.code.get('Lists.tsx')).toContain('into: { list: timeline, type: "Message" }');
      expect(built.code.get('Lists.tsx')).toContain('into: { list: data.inbox, type: "Message" }');
      expect(built.code.get('live.ts')).toContain('into: { list: conversation.data.value, type: "Message" }!');
    });

    describe.each(['react', 'preact'] as const)('on %s', (view) => {
      let mount: Awaited<ReturnType<typeof views>>;
      let load: <T>(entry: string) => Promise<T>;
      beforeAll(async () => {
        mount = await views(view);
        load = built.write(view);
      });

      describe.each(['document cache', 'Graphcache'] as const)('with %s', (cache) => {
        type Lists = { Timeline: unknown; Inbox: unknown; Board: unknown };
        const cases = [
          [
            'startQuery(timelineQuery, id), read with ?. and ?? []',
            'Timeline',
            { id: 't1' },
            'hello/annhi/bobsend',
            'hello/annhi/bobnew/mesend',
            'hello/annhi/bobnew!/mesend',
          ],
          [
            'data.inbox, a member of what startQuery(pageQuery, 10) returns',
            'Inbox',
            {},
            'Printerhellohisend',
            'Printernewhellohisend',
            'Printerhellohinew!send',
          ],
          [
            'startQuery(boardQuery, name), behind !, of an object with no key fields',
            'Board',
            { name: 'b' },
            'hellohisend',
            'newhellohisend',
            'hellohinew!send',
          ],
        ] as const;

        it.each(cases)(
          '%s: shows the new message while the mutation runs, then what the server answers',
          async (_case, component, props, before, during, after) => {
            const lists = await load<Lists>('Lists.tsx');
            const api = await server(cache);
            const screen = await mount(api.client, (h) => h(lists[component] as never, props));
            await until(() => expect(screen.text()).toBe(before));
            const release = api.hold();
            await screen.click('#send');
            await until(() => expect(screen.text()).toBe(during));
            release();
            await until(() => expect(screen.text()).toBe(after));
            await screen.unmount();
          },
        );

        it.each(cases)(
          '%s: takes the new message back when the server refuses',
          async (_case, component, props, before, during) => {
            const lists = await load<Lists>('Lists.tsx');
            const api = await server(cache);
            const screen = await mount(api.client, (h) => h(lists[component] as never, props));
            await until(() => expect(screen.text()).toBe(before));
            const release = api.hold();
            api.control.fail = true;
            await screen.click('#send');
            await until(() => expect(screen.text()).toBe(during));
            release();
            await until(() => expect(screen.text()).toBe(before));
            await screen.unmount();
          },
        );

        it('the live form, into: conversation.data.value: shows the new message while the mutation runs, then what the server answers, or nothing of it when refused', async () => {
          const fresh = built.write(view);
          const api = await server(cache);
          const live = await fresh<{ bodies(): string[]; send(body: string): Promise<unknown> }>('live.ts');
          const seen: string[][] = [];
          const stop = effect(() => void seen.push(live.bodies()));
          await until(() => expect(seen.at(-1)).toEqual(['hello/ann', 'hi/bob']));
          let release = api.hold();
          const sent = live.send('new');
          await until(() => expect(seen.at(-1)).toEqual(['hello/ann', 'hi/bob', 'new/me']));
          release();
          await sent;
          await until(() => expect(seen.at(-1)).toEqual(['hello/ann', 'hi/bob', 'new!/me']));
          release = api.hold();
          api.control.fail = true;
          const refused = live.send('again').catch(() => {});
          await until(() => expect(seen.at(-1)).toEqual(['hello/ann', 'hi/bob', 'new!/me', 'again/me']));
          release();
          await refused;
          await until(() => expect(seen.at(-1)).toEqual(['hello/ann', 'hi/bob', 'new!/me']));
          stop();
        });
      });
    });
  },
);
