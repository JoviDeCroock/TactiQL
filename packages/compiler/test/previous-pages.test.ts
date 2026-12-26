/**
 * Feeds read from their end: `startPages(page, { previous })` and `definePages(page, { previous })`
 * (a chat, a log). The operation is built as for `next`; the object passes through to the
 * runtime as written, a definition names its direction; `{ next, previous }` together is
 * TACTIQL1295; and the generated module types the feed by its direction, so `loadMore()` on a
 * `{ previous }` feed and `loadPrevious()` on a forward one are type errors. An insert into a
 * `{ previous }` feed names its end (TACTIQL1296).
 */
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Compiler,
  mutationAsks,
  resolveConfig,
  screenFixtureOf,
  type BackendName,
  type Diagnostic,
} from '../src/index.ts';
import { compileLimit, tscDiagnostics } from '../../../vitest.shared.ts';
import { runtimeStub } from './projectRuntime.ts';

const here = dirname(fileURLToPath(import.meta.url));
const runtime = join(here, '..', '..', 'runtime', 'src');
/** React's types, for the JSX of the project `tsc` checks. */
const reactTypes = join(here, '..', '..', 'runtime', 'node_modules', '@types', 'react');
const scratch = join(here, '.scratch', `previous-pages-${process.pid}`);

const SDL = `
type Query { messages(channel: ID!, last: Int!, before: String): MessageConnection! todoPages(first: Int!, after: String): TodoConnection! log(fromEnd: Int!, count: Int!): [Message!]! }
type Message { id: ID! text: String! }
type MessageConnection { edges: [MessageEdge!]! pageInfo: PageInfo! }
type MessageEdge { cursor: String! node: Message! }
type Todo { id: ID! text: String! }
type TodoConnection { edges: [TodoEdge!]! pageInfo: PageInfo! }
type TodoEdge { cursor: String! node: Todo! }
type PageInfo { hasNextPage: Boolean! endCursor: String hasPreviousPage: Boolean! startCursor: String }
type Mutation { sendMessage(channel: ID!, text: String!): Message! addTodo(text: String!): Todo! }
`;

const FILES: Record<string, string> = {
  'Chat.tsx': `import { startPages } from './graphql';

export function Chat({ channel }: { channel: string }) {
  const feed = startPages(
    (query, before: string | null = null) => query.messages({ channel, last: 20, before }),
    { previous: (page) => (page.pageInfo.hasPreviousPage ? page.pageInfo.startCursor : null) },
  );
  return (
    <ul>
      {feed.hasPrevious && <button onClick={() => feed.loadPrevious()}>earlier</button>}
      {feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.cursor}>{edge.node.text}</li>)}
    </ul>
  );
}
`,
  'queries.ts': `import { definePages } from './graphql';

export const history = definePages(
  (query, before: string | null = null, channel: string = 'general') => query.messages({ channel, last: 20, before }),
  { previous: (page) => (page.pageInfo.hasPreviousPage ? page.pageInfo.startCursor : null) },
);

export const todos = definePages(
  (query, after: string | null = null) => query.todoPages({ first: 20, after }),
  { next: (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null) },
);
`,
  'History.tsx': `import { startPages } from './graphql';
import { history, todos } from './queries';

export function History() {
  const feed = startPages(history, 'general');
  const list = startPages(todos);
  return (
    <ul>
      {feed.hasPrevious && <button onClick={() => feed.loadPrevious()}>earlier</button>}
      {feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.text}</li>)}
      {list.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.text}</li>)}
      {list.hasMore && <button onClick={() => list.loadMore()}>more</button>}
    </ul>
  );
}
`,
  // The two ways a direction is mistaken: each a type error of the generated module's types.
  'Wrong.tsx': `import { startPages } from './graphql';
import { history, todos } from './queries';

export function Wrong() {
  const feed = startPages(history, 'general');
  const list = startPages(todos);
  return <button onClick={() => { void feed.loadMore(); void list.loadPrevious(); }}>{feed.pages.length + list.pages.length}</button>;
}
`,
  // An insert at the end of a { previous } feed: by cursor it asks nothing, by offset (counted from the end) its pages are asked.
  'Ends.tsx': `import { startMutation, startPages, temporaryId } from './graphql';

export function Ends({ channel }: { channel: string }) {
  const mutation = startMutation();
  const chat = startPages(
    (query, before: string | null = null) => query.messages({ channel, last: 20, before }),
    { previous: (page) => (page.pageInfo.hasPreviousPage ? page.pageInfo.startCursor : null) },
  );
  const log = startPages(
    (query, fromEnd: number = 0) => query.log({ fromEnd, count: 20 }),
    { previous: (page, fromEnd) => (page.length === 20 ? fromEnd + 20 : null) },
  );
  const send = (text: string) => mutation.sendMessage({ channel, text }, { insert: { into: chat, value: { id: temporaryId(), text }, at: 'end' } });
  const note = (text: string) => mutation.sendMessage({ channel, text }, { insert: { into: log, value: { id: temporaryId(), text }, at: 'end' } });
  return (
    <ul>
      {chat.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.text}</li>)}
      {log.pages.flat().map((message) => <li key={message.id}>{message.text}</li>)}
      <li><button onClick={() => send('hi')}>send</button><button onClick={() => note('hi')}>note</button></li>
    </ul>
  );
}
`,
  // An insert into each: a { previous } feed's names its end (TACTIQL1296 without it), a forward feed's need not.
  'Send.tsx': `import { startMutation, startPages, temporaryId } from './graphql';

export function Send({ channel }: { channel: string }) {
  const mutation = startMutation();
  const feed = startPages(
    (query, before: string | null = null) => query.messages({ channel, last: 20, before }),
    { previous: (page) => (page.pageInfo.hasPreviousPage ? page.pageInfo.startCursor : null) },
  );
  const list = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 20, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  const send = (text: string) => {
    mutation.sendMessage({ channel, text }, { insert: { into: feed, value: { id: temporaryId(), text } } });
    mutation.sendMessage({ channel, text }, { insert: { into: feed, value: { id: temporaryId(), text }, at: 'end' } });
    mutation.addTodo({ text }, { insert: { into: list, value: { id: temporaryId(), text } } });
  };
  return (
    <ul>
      {feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.text}</li>)}
      {list.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.text}</li>)}
      <li><button onClick={() => send('hi')}>send</button></li>
    </ul>
  );
}
`,
  // A function that returns what is not the page parameter: the same error either way, at the function that is wrong.
  'Returns.tsx': `import { startPages } from './graphql';

export function Returns({ channel }: { channel: string }) {
  const back = startPages(
    (query, before: string | null = null) => query.messages({ channel, last: 20, before }),
    { previous: (page) => page.edges.length },
  );
  const forth = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 20, after }),
    (page) => page.edges.length,
  );
  return <p>{back.pages.length + forth.pages.length}</p>;
}
`,
  'Both.tsx': `import { definePages, startPages } from './graphql';

export function Both() {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 20, after }),
    { next: (page) => page.pageInfo.endCursor, previous: (page) => page.pageInfo.startCursor },
  );
  return <p>{feed.pages.length}</p>;
}

export const both = definePages(
  (query, after: string | null = null) => query.todoPages({ first: 20, after }),
  { next: (page) => page.pageInfo.endCursor, previous: (page) => page.pageInfo.startCursor },
);
`,
};

/**
 * A project of `files` under `src/` in a directory of its own. The compiler reads tsconfig.json, which declares the
 * runtime with the stub the other compiler tests use (mapped to the runtime's sources, every check would analyse those
 * too); `tsc` reads tsconfig.tsc.json, which maps it to the runtime's sources, whose types the generated module's are
 * checked against.
 */
function write(name: string, files: Record<string, string>): string {
  const root = join(scratch, name);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'schema.graphql'), SDL);
  const compilerOptions = {
    target: 'es2023',
    lib: ['es2023', 'dom'],
    module: 'esnext',
    jsx: 'react-jsx',
    moduleResolution: 'bundler',
    strict: true,
    noEmit: true,
    allowImportingTsExtensions: true,
    skipLibCheck: true,
    types: [],
    paths: { react: [join(reactTypes, 'index.d.ts')], 'react/*': [join(reactTypes, '*')] },
  };
  writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions, include: ['src'] }));
  writeFileSync(
    join(root, 'tsconfig.tsc.json'),
    JSON.stringify({
      compilerOptions: {
        ...compilerOptions,
        paths: {
          ...compilerOptions.paths,
          '@tactiql/runtime': [join(runtime, 'index.ts')],
          '@tactiql/runtime/*': [join(runtime, '*.ts')],
        },
      },
      include: ['src'],
      exclude: ['src/runtime.d.ts'],
    }),
  );
  copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
  for (const [file, text] of Object.entries(files)) writeFileSync(join(root, 'src', file), text);
  return root;
}

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe.each<BackendName>(['typescript', 'tsrs'])('feeds read from their end on %s', (backend) => {
  let compiler: Compiler;
  let root: string;
  const src = (file: string) => join(root, 'src', file);
  const show = (diagnostics: readonly Diagnostic[]) =>
    diagnostics.map(
      (diagnostic) =>
        `${diagnostic.file.slice(root.length + 5)}:${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`,
    );

  beforeAll(async () => {
    root = write(backend, FILES);
    const config = resolveConfig({ root, schema: 'schema.graphql', backend });
    compiler = await Compiler.create(config);
  }, compileLimit(24));
  afterAll(() => compiler?.close());

  const operation = (name: string) => compiler.check().operations.find((candidate) => candidate.name === name)!;

  it('builds the operation of a { previous } feed as for next: its page function, and what the function in the object reads', () => {
    expect(operation('Chat_feedPagesQuery').document).toMatchInlineSnapshot(`
      "query Chat_feedPagesQuery($channel: ID!, $before: String) {
        messages_fcc5666d: messages(before: $before, channel: $channel, last: 20) {
          __typename
          edges {
            __typename
            cursor
            node {
              __typename
              id
              text
            }
          }
          pageInfo {
            __typename
            hasPreviousPage
            startCursor
          }
        }
      }
      "
    `);
  });

  it('marks the pages operation of a { previous } feed with its direction (what tactiql print shows); a forward feed has none', () => {
    const operations = compiler.check().operations;
    const direction = (name: string) => operations.find((candidate) => candidate.name === name)?.direction ?? 'next';
    expect(
      operations
        .filter((candidate) => candidate.direction)
        .map((candidate) => candidate.name)
        .sort(),
    ).toEqual([
      'Chat_feedPagesQuery',
      'Ends_chatPagesQuery',
      'Ends_logPagesQuery',
      'Returns_backPagesQuery',
      'Send_feedPagesQuery',
      'queries_historyPagesQuery',
    ]);
    expect(direction('queries_todosPagesQuery')).toBe('next');
  });

  it('prints a fixture whose page one says there is a page before it, and whose earlier page is empty and says there is none (print --fixture)', () => {
    const code = screenFixtureOf(compiler, 'Chat', { files: [src('Chat.tsx')] })!.code;
    type Page = {
      edges: { cursor: string; node: { text: string } }[];
      pageInfo: { hasPreviousPage: boolean; startCursor: string | null };
    };
    const fixture = new Function('mockClient', `return ${code};`)((value: object) => value) as {
      query: { messages: (args: { channel: string; before: string | null }) => Page };
    };
    const first = fixture.query.messages({ channel: 'general', before: null });
    expect(first.edges.length).toBeGreaterThan(0);
    expect(first.pageInfo).toEqual({ hasPreviousPage: true, startCursor: expect.any(String) });
    // What loadPrevious() is answered: nothing more, so the feed's hasPrevious turns false.
    expect(fixture.query.messages({ channel: 'general', before: first.pageInfo.startCursor })).toEqual({
      edges: [],
      pageInfo: { hasPreviousPage: false, startCursor: null },
    });
  });

  it('passes the object to the runtime as written, and a definition names its direction', () => {
    const chat = compiler.transform(src('Chat.tsx'))!;
    expect(chat.diagnostics).toEqual([]);
    expect(chat.code).toContain(
      '{ previous: (page) => (page.pageInfo.hasPreviousPage ? page.pageInfo.startCursor : null) }',
    );
    const { code, diagnostics } = compiler.transform(src('queries.ts'))!;
    expect(diagnostics).toEqual([]);
    expect(code).toMatch(
      /export const history = \{ artifact: \$tactiql_queries_historyPagesQuery, arity: 1, variables: .*, read: [^]*, previous: \(page\) => \(page\.pageInfo\.hasPreviousPage \? page\.pageInfo\.startCursor : null\), pages: true \};/,
    );
    expect(code).toMatch(
      /export const todos = \{ artifact: [^]*, next: \(page\) => \(page\.pageInfo\.hasNextPage \? page\.pageInfo\.endCursor : null\), pages: true \};/,
    );
  });

  it('asks nothing after an insert at the end of a { previous } feed paged by cursor, and the pages of one paged by offset (tactiql print, as the runtime decides)', () => {
    const operations = compiler.check().operations;
    const queries = operations.filter((candidate) => candidate.kind === 'query');
    const call = (name: string) =>
      operations.find((candidate) => candidate.kind === 'mutation' && candidate.name.startsWith(`Ends_${name}_`))!;
    expect(call('send').insertsInto).toEqual([
      {
        list: 'the feed',
        type: 'Message',
        feeds: ['Ends_chatPagesQuery'],
        quiet: 'appended at the end of a { previous } feed',
      },
    ]);
    expect(call('note').insertsInto).toEqual([{ list: 'the feed', type: 'Message', feeds: ['Ends_logPagesQuery'] }]);
    const asked = (name: string, query: string) =>
      mutationAsks(call(name), queries).find((ask) => ask.query === query)!;
    expect(asked('send', 'Ends_chatPagesQuery').why).not.toContain('inserts into the feed');
    expect(asked('note', 'Ends_logPagesQuery')).toMatchObject({
      asked: 'yes',
      why: expect.arrayContaining(['inserts into the feed']),
    });
  });

  it('reports { next, previous } together (TACTIQL1295), with what to write instead', () => {
    const { diagnostics } = compiler.transform(src('Both.tsx'))!;
    expect(show(diagnostics)).toEqual(['Both.tsx:6:5 TACTIQL1295', 'Both.tsx:13:3 TACTIQL1295']);
    expect(diagnostics[0]!.message).toMatch(
      /^A feed pages one way for now: startPages\(\) takes \{ next \} or \{ previous \}, not both\..*start two feeds from its cursor/,
    );
    expect(diagnostics[1]!.message).toMatch(/^A feed pages one way for now: definePages\(\) takes/);
  });

  it("reports an insert into a { previous } feed that does not name its end (TACTIQL1296); at: 'end' and a forward feed's insert compile", () => {
    const { code, diagnostics } = compiler.transform(src('Send.tsx'))!;
    expect(show(diagnostics)).toEqual(['Send.tsx:14:63 TACTIQL1296']);
    expect(diagnostics[0]!.message).toMatch(
      /^"feed" is a feed read from its end \(\{ previous \}\), so the insert of .* names the end it goes to: at: 'end' for a new item/,
    );
    expect(diagnostics[0]!.help ?? '').toContain("at: 'end'");
    void code;
  });

  it.runIf(backend === 'typescript')(
    'types the feed by its direction: loadMore() on a { previous } feed and loadPrevious() on a forward one do not compile; a { previous } function of the wrong type is the error next gives',
    { timeout: compileLimit(12) },
    () => {
      const output = tscDiagnostics(root, ['-p', join(root, 'tsconfig.tsc.json')]);
      // The project's own modules (Both.tsx is wrong on purpose, see TACTIQL1295), not the runtime's sources it is mapped to.
      const errors = output
        .split('\n')
        .filter((line) => /^src\/.*error TS\d+/.test(line) && !line.startsWith('src/Both.tsx'))
        .map((line) => line.replace(/^src\//, ''));
      expect(errors).toEqual([
        expect.stringMatching(/^Returns\.tsx\(6,27\): error TS2769/),
        expect.stringMatching(/^Returns\.tsx\(10,5\): error TS2769/),
        expect.stringMatching(
          /^Wrong\.tsx\(7,45\): error TS2339: Property 'loadMore' does not exist on type 'PreviousPages</,
        ),
        expect.stringMatching(
          /^Wrong\.tsx\(7,67\): error TS2339: Property 'loadPrevious' does not exist on type 'Pages</,
        ),
      ]);
      // What each says: the return type, not that the other direction's key is missing (one signature for both, not an overload each).
      const said = (at: string) => output.slice(output.indexOf(`src/${at}`)).split(/\n(?=\S)/)[0]!;
      for (const at of ['Returns.tsx(6,27)', 'Returns.tsx(10,5)']) {
        expect(said(at)).toMatch(/Type 'number' is not assignable to type 'string'\./);
        expect(said(at)).not.toMatch(/does not exist|'next'|'previous'/);
      }
    },
  );
});
