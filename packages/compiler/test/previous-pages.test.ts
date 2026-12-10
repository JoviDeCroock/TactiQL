/**
 * Feeds read from their end: `startPages(page, { previous })` and `definePages(page, { previous })`
 * (a chat, a log). The operation is built as for `next`; the object passes through to the
 * runtime as written, a definition names its direction; `{ next, previous }` together is
 * NOGQL1295; and the generated module types the feed by its direction, so `loadMore()` on a
 * `{ previous }` feed and `loadPrevious()` on a forward one are type errors. An insert into a
 * `{ previous }` feed names its end (NOGQL1296).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, type BackendName, type Diagnostic } from '../src/index.ts';
import { compileLimit } from '../../../vitest.shared.ts';

const here = dirname(fileURLToPath(import.meta.url));
const runtime = join(here, '..', '..', 'runtime', 'src');
const tsc = join(here, '..', '..', '..', 'node_modules', 'typescript', 'bin', 'tsc');
/** React's types, for the JSX of the project `tsc` checks. */
const reactTypes = join(here, '..', '..', 'runtime', 'node_modules', '@types', 'react');
const scratch = join(here, '.scratch', `previous-pages-${process.pid}`);

const SDL = `
type Query { messages(channel: ID!, last: Int!, before: String): MessageConnection! todoPages(first: Int!, after: String): TodoConnection! }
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
  // An insert into each: a { previous } feed's names its end (NOGQL1296 without it), a forward feed's need not.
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

/** A project of `files` under `src/` in a directory of its own. */
function write(name: string, files: Record<string, string>): string {
  const root = join(scratch, name);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'schema.graphql'), SDL);
  writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'es2023', lib: ['es2023', 'dom'], module: 'esnext', jsx: 'react-jsx', moduleResolution: 'bundler', strict: true, noEmit: true, allowImportingTsExtensions: true, skipLibCheck: true, types: [],
      paths: { '@nogql/runtime': [join(runtime, 'index.ts')], '@nogql/runtime/*': [join(runtime, '*.ts')], react: [join(reactTypes, 'index.d.ts')], 'react/*': [join(reactTypes, '*')] },
    },
    include: ['src'],
  }));
  for (const [file, text] of Object.entries(files)) writeFileSync(join(root, 'src', file), text);
  return root;
}

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe.each<BackendName>(['typescript', 'tsrs'])('feeds read from their end on %s', (backend) => {
  let compiler: Compiler;
  let root: string;
  const src = (file: string) => join(root, 'src', file);
  const show = (diagnostics: readonly Diagnostic[]) =>
    diagnostics.map((diagnostic) => `${diagnostic.file.slice(root.length + 5)}:${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`);

  beforeAll(async () => {
    root = write(backend, FILES);
    const config = resolveConfig({ root, schema: 'schema.graphql', backend });
    compiler = await Compiler.create(config);
    compiler.writeSchemaModule();
    compiler.update({ created: [config.output] });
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

  it('passes the object to the runtime as written, and a definition names its direction', () => {
    const chat = compiler.transform(src('Chat.tsx'))!;
    expect(chat.diagnostics).toEqual([]);
    expect(chat.code).toContain('{ previous: (page) => (page.pageInfo.hasPreviousPage ? page.pageInfo.startCursor : null) }');
    const { code, diagnostics } = compiler.transform(src('queries.ts'))!;
    expect(diagnostics).toEqual([]);
    expect(code).toMatch(/export const history = \{ artifact: \$nogql_queries_historyPagesQuery, arity: 1, variables: .*, read: [^]*, previous: \(page\) => \(page\.pageInfo\.hasPreviousPage \? page\.pageInfo\.startCursor : null\), pages: true \};/);
    expect(code).toMatch(/export const todos = \{ artifact: [^]*, next: \(page\) => \(page\.pageInfo\.hasNextPage \? page\.pageInfo\.endCursor : null\), pages: true \};/);
  });

  it('reports { next, previous } together (NOGQL1295), with what to write instead', () => {
    const { diagnostics } = compiler.transform(src('Both.tsx'))!;
    expect(show(diagnostics)).toEqual(['Both.tsx:6:5 NOGQL1295', 'Both.tsx:13:3 NOGQL1295']);
    expect(diagnostics[0]!.message).toMatch(/^A feed pages one way for now: startPages\(\) takes \{ next \} or \{ previous \}, not both\..*start two feeds from its cursor/);
    expect(diagnostics[1]!.message).toMatch(/^A feed pages one way for now: definePages\(\) takes/);
  });

  it("reports an insert into a { previous } feed that does not name its end (NOGQL1296); at: 'end' and a forward feed's insert compile", () => {
    const { code, diagnostics } = compiler.transform(src('Send.tsx'))!;
    expect(show(diagnostics)).toEqual(['Send.tsx:14:63 NOGQL1296']);
    expect(diagnostics[0]!.message).toMatch(/^"feed" is a feed read from its end \(\{ previous \}\), so the insert of .* names the end it goes to: at: 'end' for a new item/);
    expect(diagnostics[0]!.help ?? '').toContain("at: 'end'");
    void code;
  });

  it('types the feed by its direction: loadMore() on a { previous } feed and loadPrevious() on a forward one do not compile', { timeout: compileLimit(12) }, () => {
    let output = '';
    try {
      output = execFileSync(process.execPath, [tsc, '-p', join(root, 'tsconfig.json')], { cwd: root, encoding: 'utf8' });
    } catch (error) {
      output = String((error as { stdout?: string }).stdout ?? error);
    }
    // The project's own modules (Both.tsx is wrong on purpose, see NOGQL1295), not the runtime's sources it is mapped to.
    const errors = output.split('\n').filter((line) => /^src\/.*error TS\d+/.test(line) && !line.startsWith('src/Both.tsx')).map((line) => line.replace(/^src\//, ''));
    expect(errors).toEqual([
      expect.stringMatching(/^Wrong\.tsx\(7,45\): error TS2339: Property 'loadMore' does not exist on type 'PreviousPages</),
      expect.stringMatching(/^Wrong\.tsx\(7,67\): error TS2339: Property 'loadPrevious' does not exist on type 'Pages</),
    ]);
  });
});
