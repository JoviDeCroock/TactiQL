/** What a note says of a guard on something made from the data (`nodes.length`): query data, and not the component's state. */
import { describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { user: User! notes(first: Int, after: String): NoteConnection! }
type User { id: ID! name: String! friends: [User!]! }
type Note { id: ID! text: String! tags: [String!]! by: User! }
type NoteConnection { edges: [NoteEdge!]! pageInfo: PageInfo! }
type NoteEdge { cursor: String! node: Note! }
type PageInfo { hasNextPage: Boolean! endCursor: String }
`;

const APP = `import { useState } from 'react';
import { startPages, startQuery, type Note, type NoteConnection, type Pages, type User } from './graphql';
const shown = (note: { text: string }) => note.text !== '';
function Item({ note }: { note: Note }) { return <b>{note.by.name}</b>; }
function List({ feed }: { feed: Pages<NoteConnection> }) {
  const nodes = feed.pages.flatMap((page) => page.edges.map((edge) => edge.node)).filter((node) => shown(node));
  if (nodes.length === 0) return null;
  return <p>{nodes.map((node) => <Item key={node.id} note={node} />)}</p>;
}
function Open({ user }: { user: User }) {
  const [open] = useState(false);
  return <p>{open ? user.friends.map((friend) => friend.name) : null}</p>;
}
export const App = () => <List feed={startPages((query, after: string | null = null) => query.notes({ first: 10, after }), (page) => page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined)} />;
export const Other = () => <Open user={startQuery().user} />;
`;

describe.each<BackendName>(['typescript', 'tsrs'])('the note of a guard, on %s', (backend) => {
  it(
    'says query data of a list made from the data, and state of state',
    async () => {
      let notes: string[] = [];
      await checkProject(SDL, { 'App.tsx': APP }, backend, (compiler, { operations, diagnostics }) => {
        expect(diagnostics).toEqual([]);
        notes = compiler.notes(operations).map(({ line, message }) => `${line} ${message.split(', ')[0]}`);
      });
      expect(notes).toEqual(['7 "nodes.length === 0" is query data', '12 "open" is the component\'s own state']);
    },
    compileLimit(6),
  );
});
