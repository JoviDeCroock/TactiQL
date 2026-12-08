/**
 * A connection whose nodes are an interface or union (`edges { node }` or `nodes`): the value
 * of an insert is checked against what the list's items read on the type it says it is, as
 * for a list of a union, whether the list is a field read with arguments or a feed's pages.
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
type Query { ticket(id: ID!): Ticket feedPages(first: Int!, after: String): ActivityConnection! }
type Ticket { id: ID! activity(first: Int): ActivityConnection! events(first: Int): EventList! }
type ActivityConnection { edges: [ActivityEdge!]! pageInfo: PageInfo! }
type ActivityEdge { cursor: String! node: Entry! }
type EventList { nodes: [Entry!]! }
union Entry = Reply | Note
type Reply { id: ID! body: String! author: Member! }
type Note { id: ID! text: String! }
type Member { id: ID! name: String! }
type PageInfo { hasNextPage: Boolean! endCursor: String }
type Mutation { reply(ticketId: ID!, body: String!): Reply! }
`;

const FILES: Record<string, string> = {
  'react.d.ts': `declare namespace JSX {
  interface IntrinsicElements { [name: string]: any }
  interface Element {}
  interface ElementChildrenAttribute { children: {} }
}
`,
  'Ticket.tsx': `import { startMutation, startPages, startQuery, temporaryId, type Entry } from './graphql';

function Item({ entry }: { entry: Entry }) {
  return entry.__typename === 'Reply' ? <li>{entry.author.name}: {entry.body}</li> : <li>{entry.text}</li>;
}

export function Ticket({ id }: { id: string }) {
  const query = startQuery();
  const mutation = startMutation();
  const ticket = query.ticket({ id });
  const feed = startPages(
    (root, after: string | null = null) => root.feedPages({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
  );
  const send = (body: string) => {
    // A reply without its author, which the items read on a Reply: in edges, nodes and a feed.
    mutation.reply({ ticketId: id, body }, { insert: { into: ticket!.activity({ first: 20 }), value: { __typename: 'Reply', id: temporaryId(), body } } });
    mutation.reply({ ticketId: id, body }, { insert: { into: ticket!.events({ first: 20 }), value: { __typename: 'Reply', id: temporaryId(), body } } });
    mutation.reply({ ticketId: id, body }, { insert: { into: feed, value: { __typename: 'Reply', id: temporaryId(), body } } });
    // A note has every field the items read on a Note: what they read on a Reply is not asked of it.
    mutation.reply({ ticketId: id, body }, { insert: { into: ticket!.activity({ first: 20 }), value: { __typename: 'Note', id: temporaryId(), text: body } } });
    mutation.reply({ ticketId: id, body }, { insert: { into: ticket!.events({ first: 20 }), value: { __typename: 'Note', id: temporaryId(), text: body } } });
    mutation.reply({ ticketId: id, body }, { insert: { into: feed, value: { __typename: 'Note', id: temporaryId(), text: body } } });
    // A reply with its author.
    mutation.reply({ ticketId: id, body }, { insert: { into: ticket!.events({ first: 20 }), value: { __typename: 'Reply', id: temporaryId(), body, author: { id: 'm1', name: 'Mia' } } } });
  };
  return ticket ? (
    <section>
      <ul>{ticket.activity({ first: 20 }).edges.map((edge) => <Item key={edge.cursor} entry={edge.node} />)}</ul>
      <ul>{ticket.events({ first: 20 }).nodes.map((entry) => <Item key={entry.id} entry={entry} />)}</ul>
      <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <Item key={edge.cursor} entry={edge.node} />)}</ul>
      <button onClick={() => send('hi')}>send</button>
    </section>
  ) : null;
}
`,
};

describe.each<BackendName>(['typescript', 'tsrs'])('inserting into a connection whose nodes are a union, on %s', (backend) => {
  let compiler: Compiler;
  let root: string;
  let diagnostics: Diagnostic[];
  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'nogql-connections-')));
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

  it('checks a value of a member type against what the items read on that type, for edges, nodes and a feed', () => {
    expect(diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code}: ${diagnostic.message.split(':')[0]}`)).toEqual([
      '17 NOGQL1129: The value reply() inserts into ticket!.activity({ first',
      '18 NOGQL1129: The value reply() inserts into ticket!.events({ first',
      '19 NOGQL1129: The value reply() inserts into feed has no "author", which Ticket_Item_entry (Ticket.tsx',
    ]);
    for (const diagnostic of diagnostics) expect(diagnostic.message).toContain('has no "author", which Ticket_Item_entry (Ticket.tsx:4) reads on each Reply of that list');
  });
});
