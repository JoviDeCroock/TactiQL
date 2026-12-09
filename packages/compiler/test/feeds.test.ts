/**
 * `insert: { into: feed }` where the feed is not started in the same module: handed down as
 * a prop, returned by a hook, kept in a context (followed to each provider). The value inserted is checked against what
 * the feed's items read wherever the feed can be followed to its `startPages()`; where it
 * cannot, the insert says so in a note instead of checking nothing without a word.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BackendName } from '../src/backend.ts';
import { Compiler, resolveConfig, type Diagnostic } from '../src/index.ts';

const runtime = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'runtime', 'src');

const SDL = `
type Query { todoPages(first: Int!, after: String): TodoConnection! }
type Todo { id: ID! text: String! done: Boolean! }
type TodoConnection { edges: [TodoEdge!]! pageInfo: PageInfo! }
type TodoEdge { cursor: String! node: Todo! }
type PageInfo { hasNextPage: Boolean! endCursor: String }
type Mutation { addTodo(text: String!): Todo! }
`;

const FILES: Record<string, string> = {
  'react.d.ts': `declare namespace JSX {
  interface IntrinsicElements { [name: string]: any }
  interface Element {}
  interface ElementChildrenAttribute { children: {} }
}
declare module 'react' {
  export interface Context<T> { readonly Provider: (props: { value: T; children?: unknown }) => JSX.Element }
  export function createContext<T>(value: T): Context<T>;
  export function useContext<T>(context: Context<T>): T;
}
`,
  'Feed.ts': `import { startPages } from './graphql';

export function useFeed() {
  return startPages(
    (root, after: string | null = null) => root.todoPages({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
  );
}
export type Feed = ReturnType<typeof useFeed>;
`,
  // Each item of the feed is read for its text and done.
  'Screen.tsx': `import { useFeed } from './Feed';
import { AddContext, FeedContext } from './AddContext';
import { AddEither } from './AddEither';
import { AddFull } from './AddFull';
import { AddHook } from './AddHook';
import { AddProp } from './AddProp';

export function Screen() {
  const feed = useFeed();
  return (
    <FeedContext.Provider value={feed}>
      {feed.pages.flatMap((page) => page.edges).map((edge) => <p key={edge.cursor}>{edge.node.text} {String(edge.node.done)}</p>)}
      <AddProp feed={feed} />
      <AddFull feed={feed} />
      <AddHook />
      <AddContext />
      <AddEither feed={feed} />
    </FeedContext.Provider>
  );
}
`,
  'AddProp.tsx': `import { startMutation, temporaryId } from './graphql';
import type { Feed } from './Feed';

export function AddProp({ feed }: { feed: Feed }) {
  const mutation = startMutation();
  const add = (text: string) => mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text } } });
  return <button onClick={() => add('new')}>add</button>;
}
`,
  'AddHook.tsx': `import { startMutation, temporaryId } from './graphql';
import { useFeed } from './Feed';

export function AddHook() {
  const feed = useFeed();
  const mutation = startMutation();
  const add = (text: string) => mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text } } });
  return <button onClick={() => add('new')}>add</button>;
}
`,
  'AddContext.tsx': `import { createContext, useContext } from 'react';
import { startMutation, temporaryId } from './graphql';
import type { Feed } from './Feed';

export const FeedContext = createContext<Feed | null>(null);

export function AddContext() {
  const feed = useContext(FeedContext)!;
  const mutation = startMutation();
  const add = (text: string) => mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text } } });
  return <button onClick={() => add('new')}>add</button>;
}
`,
  // A context no component of the project provides: nothing says which feed it holds.
  'AddUnprovided.tsx': `import { createContext, useContext } from 'react';
import { startMutation, temporaryId } from './graphql';
import type { Feed } from './Feed';

export const LostContext = createContext<Feed | null>(null);

export function AddUnprovided() {
  const feed = useContext(LostContext)!;
  const mutation = startMutation();
  const add = (text: string) => mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text } } });
  return <button onClick={() => add('new')}>add</button>;
}
`,
  // A component of a library: nothing in the project renders it, so nothing says which feed it gets.
  'AddLoose.tsx': `import { startMutation, temporaryId, type Pages, type TodoConnection } from './graphql';

export function AddLoose({ feed }: { feed: Pages<TodoConnection> }) {
  const mutation = startMutation();
  const add = (text: string) => mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text } } });
  return <button onClick={() => add('new')}>add</button>;
}
`,
  // Rendered with the feed, and with one of a list of feeds: checked against the one it can follow.
  'AddEither.tsx': `import { startMutation, temporaryId } from './graphql';
import type { Feed } from './Feed';

export function AddEither({ feed }: { feed: Feed }) {
  const mutation = startMutation();
  const add = (text: string) => mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text } } });
  return <button onClick={() => add('new')}>add</button>;
}
`,
  'Feeds.tsx': `import { AddEither } from './AddEither';
import type { Feed } from './Feed';

export function Feeds({ feeds }: { feeds: readonly Feed[] }) {
  return <AddEither feed={feeds[0]!} />;
}
`,
  // Every field the items read: nothing to say.
  'AddFull.tsx': `import { startMutation, temporaryId } from './graphql';
import type { Feed } from './Feed';

export function AddFull({ feed }: { feed: Feed }) {
  const mutation = startMutation();
  const add = (text: string) => mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text, done: false } } });
  return <button onClick={() => add('new')}>add</button>;
}
`,
};

describe.each<BackendName>(['typescript', 'tsrs'])('inserting into a feed started elsewhere, on %s', (backend) => {
  let compiler: Compiler;
  let root: string;
  let diagnostics: Diagnostic[];
  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'nogql-feeds-')));
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'schema.graphql'), SDL);
    writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({
      compilerOptions: {
        target: 'es2023', module: 'esnext', jsx: 'preserve', moduleResolution: 'bundler', strict: true, noEmit: true, skipLibCheck: true, types: [],
        paths: { '@nogql/runtime': [join(runtime, 'index.ts')], '@nogql/runtime/*': [join(runtime, '*.ts')] },
      },
      include: ['src'],
    }));
    for (const [name, text] of Object.entries(FILES)) writeFileSync(join(root, 'src', name), text);
    const config = resolveConfig({ root, schema: 'schema.graphql', backend });
    compiler = await Compiler.create(config);
    compiler.writeSchemaModule();
    compiler.update({ created: [config.output] });
    diagnostics = compiler.check().diagnostics;
  }, 240_000);
  afterAll(() => {
    compiler?.close();
    rmSync(root, { recursive: true, force: true });
  });

  const of = (file: string) => diagnostics.filter((diagnostic) => diagnostic.file.endsWith(`/${file}`))
    .map((diagnostic) => `${diagnostic.line} ${diagnostic.severity} ${diagnostic.code}: ${diagnostic.message}`);

  it('checks the value against the feed it is handed as a prop', () => {
    expect(of('AddProp.tsx')).toEqual([
      expect.stringMatching(/^6 error NOGQL1129: The value addTodo\(\) inserts into feed has no "done", which .* reads on each Todo of that list/),
    ]);
  });

  it('checks the value against the feed a hook returns', () => {
    expect(of('AddHook.tsx')).toEqual([
      expect.stringMatching(/^7 error NOGQL1129: The value addTodo\(\) inserts into feed has no "done", which .* reads on each Todo of that list/),
    ]);
  });

  it('says in a note on the insert that a feed nothing in the project hands it is not checked', () => {
    expect(of('AddLoose.tsx')).toEqual([
      '5 warning NOGQL1276: The value addTodo() inserts into feed is not checked against what the feed\'s items read: the compiler cannot follow ' +
        'the feed to its startPages() past the parameter at AddLoose.tsx:3:26, which nothing in the project passes it. A field the items read ' +
        'that the value lacks is not reported, and the list would not show the new object until the server answers. Hand the feed down as a ' +
        'prop from the component that starts it, or start it in a hook this component calls.',
    ]);
  });

  it('says in a note on the insert that a feed read from a context nothing provides is not checked, and to provide it', () => {
    expect(of('AddUnprovided.tsx')).toEqual([
      '10 warning NOGQL1276: The value addTodo() inserts into feed is not checked against what the feed\'s items read: the compiler cannot follow ' +
        'the feed to its startPages() past the context LostContext, which no component of the project provides. A field the items read ' +
        'that the value lacks is not reported, and the list would not show the new object until the server answers. Provide LostContext ' +
        'with the feed in the component that starts it (<LostContext value={feed}>), or start the feed in a hook this component calls.',
    ]);
    expect(diagnostics.find((diagnostic) => diagnostic.file.endsWith('/AddUnprovided.tsx'))?.recipe).toBe('provide');
    expect(diagnostics.find((diagnostic) => diagnostic.file.endsWith('/AddLoose.tsx'))?.recipe).toBe('hand-down');
  });

  it('checks the value against the feeds it can follow, and says where it stopped', () => {
    expect(of('AddEither.tsx')).toEqual([
      expect.stringMatching(/^6 warning NOGQL1276: The value addTodo\(\) inserts into feed is checked only against the feeds the compiler can follow it to: the compiler cannot follow the feed to its startPages\(\) past "feeds\[0\]"\./),
      expect.stringMatching(/^6 error NOGQL1129: The value addTodo\(\) inserts into feed has no "done", which Screen_useFeed_pages \(Screen\.tsx:12\) reads/),
    ]);
  });

  it('checks the value against the feed a context holds, followed to the feed of its provider', () => {
    expect(of('AddContext.tsx')).toEqual([
      expect.stringMatching(/^10 error NOGQL1129: The value addTodo\(\) inserts into feed has no "done", which Screen_useFeed_pages \(Screen\.tsx:12\) reads on each Todo of that list/),
    ]);
  });

  it('says nothing of a value with every field the items read', () => {
    expect(of('AddFull.tsx')).toEqual([]);
    expect(of('Screen.tsx')).toEqual([]);
    expect(of('Feed.ts')).toEqual([]);
  });
});
