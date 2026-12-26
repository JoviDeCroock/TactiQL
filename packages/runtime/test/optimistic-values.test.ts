/**
 * Optimistic values an app writes the natural way, compiled by the tactiql compiler and run
 * on this runtime with Preact against an in-process GraphQL server that holds each
 * mutation's answer until the test lets it go: what shows while it runs, and after.
 *
 * The schema is a help desk's: a ticket's timeline is a list of a union whose replies carry
 * a list of attachments, notifications are marked read all at once by a mutation that
 * returns a Boolean, and assigning a ticket may clear its assignee.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Window } from 'happy-dom';
import { buildSchema, graphql } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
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
const { h, render } = await import('preact');
const { act } = await import('preact/test-utils');
const { Suspense } = await import('preact/compat');

const here = dirname(fileURLToPath(import.meta.url));
const sources = join(here, '..', 'src');
const scratch = join(here, '.scratch', `values-${process.pid}`);

const SDL = `
type Query {
  ticket(id: ID!): Ticket
  viewer: Member!
  notifications: [Notification!]!
}
type Ticket {
  id: ID!
  subject: String!
  assignee: Member
  timeline(first: Int): [TimelineItem!]!
  activity(first: Int): ActivityConnection!
  watchers: [Member!]!
  followers: [Member]!
  steps: [Step!]!
  desk: Desk!
}
type Desk { lead: Member deputy: Member }
type Step { text: String! }
type ActivityConnection { edges: [ActivityEdge!]! nodes: [TimelineItem!]! }
type ActivityEdge { cursor: String! node: TimelineItem! }
union TimelineItem = CustomerMessage | AgentReply | SystemEvent
type CustomerMessage { id: ID! body: String! author: Customer! attachments: [Attachment!]! }
type AgentReply { id: ID! body: String! author: Member! attachments: [Attachment!]! handoff: Party }
"""Who a reply hands the ticket to."""
union Party = Customer | Member
type SystemEvent { id: ID! text: String! }
type Attachment { id: ID! filename: String! size: Int! }
type Customer { id: ID! name: String! }
type Member { id: ID! name: String! }
type Notification { id: ID! text: String! read: Boolean! }
input AttachmentInput { filename: String! size: Int! }
type Mutation {
  reply(ticketId: ID!, body: String!, attachments: [AttachmentInput!]): AgentReply!
  assignTicket(id: ID!, assigneeId: ID): Ticket!
  unwatch(ticketId: ID!, memberId: ID!): Ticket!
  reorderWatchers(ticketId: ID!): Ticket!
  rearrangeFollowers(ticketId: ID!): Ticket!
  reorderSteps(ticketId: ID!): Ticket!
  markNotificationsRead: Boolean!
}
`;
const schema = buildSchema(SDL);

/** The server's state, which each test starts from anew. */
function serverState() {
  const members = [
    { id: 'm1', name: 'Mia' },
    { id: 'm2', name: 'Max' },
  ];
  const state = {
    members,
    ticket: {
      id: 't1',
      subject: 'Printer on fire',
      assignee: members[1] as { id: string; name: string } | null,
      watchers: [members[0], members[1]] as { id: string; name: string }[],
      followers: [members[0], null, members[1]] as ({ id: string; name: string } | null)[],
      steps: [{ text: 'unplug' }, { text: 'spray' }],
      desk: { lead: members[1], deputy: members[0] },
      timeline: [
        {
          __typename: 'CustomerMessage',
          id: 'c1',
          body: 'Help',
          author: { id: 'k1', name: 'Kim' },
          attachments: [{ id: 'a1', filename: 'fire.jpg', size: 3 }],
        },
        { __typename: 'SystemEvent', id: 'e1', text: 'opened' },
      ] as Record<string, unknown>[],
    },
    notifications: [
      { id: 'n1', text: 'new ticket', read: false },
      { id: 'n2', text: 'reply', read: false },
      { id: 'n3', text: 'old', read: true },
    ],
    replies: 0,
  };
  return state;
}

/** A project of `files` under `src/`, compiled module by module and loaded from a build directory. */
/**
 * The project compiled once per backend, in the describe's hook: `files` compiled and transformed, `broken` (files that
 * must fail) compiled beside them for their diagnostics, never transformed. A case compiles nothing of its own, so a busy
 * machine slows the hook, whose limit is the compile's, and not a case.
 */
async function project(backend: BackendName, files: Record<string, string>, broken: Record<string, string> = {}) {
  const root = join(scratch, backend);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'schema.graphql'), SDL);
  writeFileSync(join(root, 'tsconfig.json'), fixtureTsconfig('preact'));
  for (const [file, text] of Object.entries({ ...files, ...broken })) writeFileSync(join(root, 'src', file), text);
  const config = resolveConfig({ root, schema: 'schema.graphql', backend, runtime: '@tactiql/runtime/preact' });
  const compiler = await Compiler.create(config);
  const diagnostics: Diagnostic[] = compiler.check().diagnostics;
  const out = join(root, 'out', 'src');
  mkdirSync(out, { recursive: true });
  for (const file of ['graphql.ts', ...Object.keys(files)]) {
    const path = join(root, 'src', file);
    const code =
      (file === 'graphql.ts' ? undefined : compiler.transform(path, undefined, { verify: true })?.code) ??
      readFileSync(path, 'utf8');
    const resolved = code.replace(
      /(["'])@tactiql\/runtime(?:\/(\w+))?\1/g,
      (_match, quote: string, entry: string | undefined) =>
        `${quote}${join(sources, `${entry ?? 'index'}.ts`)}${quote}`,
    );
    writeFileSync(join(out, file), (file.endsWith('.tsx') ? '/** @jsxImportSource preact */\n' : '') + resolved);
  }
  compiler.close();
  return { diagnostics, load: async <T>(entry: string) => (await import(pathToFileURL(join(out, entry)).href)) as T };
}

/** A client of a server on `state` whose mutations answer when the test calls `release()` (or fail with `fail: true`). */
async function server(state: ReturnType<typeof serverState>) {
  const { Client, cacheExchange, fetchExchange } = await import('@urql/core');
  const held: { release: () => void; fail: boolean }[] = [];
  const rootValue = {
    ticket: ({ id }: { id: string }) =>
      id === state.ticket.id
        ? {
            ...state.ticket,
            timeline: ({ first }: { first?: number | null }) => state.ticket.timeline.slice(0, first ?? undefined),
            activity: ({ first }: { first?: number | null }) => {
              const nodes = state.ticket.timeline.slice(0, first ?? undefined);
              return { edges: nodes.map((node) => ({ cursor: node.id, node })), nodes };
            },
          }
        : null,
    viewer: () => state.members[0],
    notifications: () => state.notifications,
    reply: ({ body, attachments }: { body: string; attachments?: { filename: string; size: number }[] | null }) => {
      const reply = {
        __typename: 'AgentReply',
        id: `r${++state.replies}`,
        body,
        author: state.members[0],
        attachments: (attachments ?? []).map((file, index) => ({ id: `r${state.replies}a${index}`, ...file })),
      };
      state.ticket.timeline.push(reply);
      return reply;
    },
    unwatch: ({ memberId }: { memberId: string }) => {
      state.ticket.watchers = state.ticket.watchers.filter((member) => member.id !== memberId);
      return state.ticket;
    },
    rearrangeFollowers: () => state.ticket,
    reorderSteps: () => state.ticket,
    reorderWatchers: () => {
      state.ticket.watchers = state.ticket.watchers.toReversed();
      return state.ticket;
    },
    assignTicket: ({ assigneeId }: { assigneeId?: string | null }) => {
      state.ticket.assignee = state.members.find((member) => member.id === assigneeId) ?? null;
      return { ...state.ticket, timeline: () => state.ticket.timeline };
    },
    markNotificationsRead: () => {
      for (const notification of state.notifications) notification.read = true;
      return true;
    },
  };
  const fetch = async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body)) as { query: string; variables?: Record<string, unknown> };
    if (body.query.trimStart().startsWith('mutation')) {
      const gate = { release: () => {}, fail: false };
      const released = new Promise<void>((resolve) => (gate.release = resolve));
      held.push(gate);
      await released;
      if (gate.fail) return Response.json({ errors: [{ message: 'The server is down' }] });
    }
    return Response.json(await graphql({ schema, source: body.query, variableValues: body.variables, rootValue }));
  };
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: [cacheExchange, fetchExchange],
    preferGetMethod: false,
    fetch: fetch as never,
  });
  return {
    client,
    /** Lets the oldest held mutation answer (or fail). */
    async answer(fail = false) {
      await until(() => expect(held.length).toBeGreaterThan(0));
      const gate = held.shift()!;
      gate.fail = fail;
      gate.release();
    },
  };
}

const FILES: Record<string, string> = {
  'Conversation.tsx': `import { startMutation, startQuery, temporaryId, type Attachment, type TimelineItem } from './graphql';

function Files({ attachments }: { attachments: readonly Attachment[] }) {
  return <span>{attachments.map((file) => \` [\${file.filename} \${file.size}]\`).join('')}</span>;
}

function Item({ item }: { item: TimelineItem }) {
  if (item.__typename === 'SystemEvent') return <li>event {item.text}</li>;
  if (item.__typename === 'AgentReply') return <li>{item.author.name}: {item.body}<Files attachments={item.attachments} /></li>;
  return <li>{item.author.name}: {item.body}<Files attachments={item.attachments} /></li>;
}

export function Conversation({ id }: { id: string }) {
  const query = startQuery();
  const mutation = startMutation();
  const ticket = query.ticket({ id });
  const viewer = query.viewer;
  const send = (body: string, files: { filename: string; size: number }[]) =>
    mutation.reply({ ticketId: id, body, attachments: files }, {
      insert: {
        into: ticket!.timeline({ first: 100 }),
        at: 'end',
        value: {
          __typename: 'AgentReply',
          id: temporaryId(),
          body,
          author: viewer,
          attachments: files.map((file) => ({ id: temporaryId(), filename: file.filename, size: file.size })),
        },
      },
    }).catch(() => undefined);
  return ticket ? (
    <section>
      <p id="me">{viewer.name}</p>
      <ul id="timeline">{ticket.timeline({ first: 100 }).map((item) => <Item key={item.id} item={item} />)}</ul>
      <button id="send" onClick={() => send('On it', [{ filename: 'log.txt', size: 12 }, { filename: 'shot.png', size: 40 }])}>send</button>
      <button id="plain" onClick={() => send('Thanks', [])}>plain</button>
    </section>
  ) : <p>none</p>;
}
`,
  'Bell.tsx': `import { startMutation, startQuery } from './graphql';

export function Bell() {
  const query = startQuery();
  const mutation = startMutation();
  const notifications = query.notifications;
  const unread = notifications.filter((notification) => !notification.read);
  // markNotificationsRead returns a Boolean: its optimistic value names each object it changes.
  const readAll = () => mutation.markNotificationsRead({
    optimistic: unread.map((notification) => ({ __typename: 'Notification' as const, id: notification.id, read: true })),
  }).catch(() => undefined);
  // The same object twice: the last write of a field is what shows.
  const twice = () => mutation.markNotificationsRead({
    optimistic: [{ __typename: 'Notification', id: 'n1', read: false }, { __typename: 'Notification', id: 'n1', read: true }],
  }).catch(() => undefined);
  const none = () => mutation.markNotificationsRead({ optimistic: [] }).catch(() => undefined);
  return (
    <section>
      <p id="unread">{unread.length} unread</p>
      <ul id="list">{notifications.map((notification) => <li key={notification.id}>{notification.text}{notification.read ? '' : ' *'}</li>)}</ul>
      <button id="read" onClick={readAll}>read all</button>
      <button id="twice" onClick={twice}>twice</button>
      <button id="none" onClick={none}>none</button>
    </section>
  );
}
`,
  'Assign.tsx': `import { startMutation, startQuery } from './graphql';

export function Assign({ id }: { id: string }) {
  const query = startQuery();
  const mutation = startMutation();
  const ticket = query.ticket({ id });
  // The assignee as a condition: a literal, or null to clear it; the whole value may be nothing.
  const assign = (member: { id: string; name: string } | null, quiet = false) =>
    mutation.assignTicket({ id, assigneeId: member?.id ?? null }, {
      optimistic: quiet ? null : { id, assignee: member ? { id: member.id, name: member.name } : null },
    }).catch(() => undefined);
  return ticket ? (
    <section>
      <p id="assignee">{ticket.assignee?.name ?? 'nobody'}</p>
      <button id="mia" onClick={() => assign({ id: 'm1', name: 'Mia' })}>Mia</button>
      <button id="clear" onClick={() => assign(null)}>clear</button>
      <button id="quiet" onClick={() => assign(null, true)}>quiet</button>
    </section>
  ) : null;
}
`,
  'Count.tsx': `import { startMutation, startQuery, temporaryId } from './graphql';

// Only how many entries the timeline has is read: an insert still adds one.
export function Count({ id }: { id: string }) {
  const query = startQuery();
  const mutation = startMutation();
  const ticket = query.ticket({ id });
  const send = () =>
    mutation.reply({ ticketId: id, body: 'Seen' }, {
      insert: { into: ticket!.timeline({ first: 50 }), at: 'end', value: { __typename: 'AgentReply', id: temporaryId() } },
    }).catch(() => undefined);
  return ticket ? (
    <section>
      <p id="count">{ticket.timeline({ first: 50 }).length} entries</p>
      <button id="send" onClick={send}>send</button>
    </section>
  ) : null;
}
`,
};

// A list of objects patched from itself: one removed, all in another order. Another query reads
// only the ids of the same watchers: each shows the list from its own items.
FILES['Watchers.tsx'] = `import { startMutation, startQuery } from './graphql';

function Ids({ id }: { id: string }) {
  const ticket = startQuery().ticket({ id });
  return <p id="ids">{ticket?.watchers.map((member) => member.id).join(' ')}</p>;
}

export function Watchers({ id }: { id: string }) {
  const query = startQuery();
  const mutation = startMutation();
  const ticket = query.ticket({ id });
  const unwatch = (memberId: string) =>
    mutation.unwatch({ ticketId: id, memberId }, { optimistic: { id, watchers: ticket!.watchers.filter((member) => member.id !== memberId) } }).catch(() => undefined);
  const reorder = () => mutation.reorderWatchers({ ticketId: id }, { optimistic: { id, watchers: ticket!.watchers.toReversed() } }).catch(() => undefined);
  return ticket ? (
    <section>
      <p id="names">{ticket.watchers.map((member) => member.name).join(' ')}</p>
      <Ids id={id} />
      <button id="unwatch" onClick={() => unwatch('m2')}>unwatch Max</button>
      <button id="reorder" onClick={reorder}>reorder</button>
    </section>
  ) : null;
}
`;

// A list of nullable items written from itself: a null keeps its place, whatever the order.
FILES['Followers.tsx'] = `import { startMutation, startQuery } from './graphql';

export function Followers({ id }: { id: string }) {
  const query = startQuery();
  const mutation = startMutation();
  const ticket = query.ticket({ id });
  if (!ticket) return null;
  const reverse = () => mutation.rearrangeFollowers({ ticketId: id }, { optimistic: { id, followers: ticket.followers.toReversed() } }).catch(() => undefined);
  const filter = () => mutation.rearrangeFollowers({ ticketId: id }, { optimistic: { id, followers: ticket.followers.filter((member) => member?.id !== 'm1') } }).catch(() => undefined);
  const slice = () => mutation.rearrangeFollowers({ ticketId: id }, { optimistic: { id, followers: ticket.followers.slice(0, 2) } }).catch(() => undefined);
  const sort = () =>
    mutation.rearrangeFollowers({ ticketId: id }, { optimistic: { id, followers: ticket.followers.toSorted((a, b) => (a?.name ?? '').localeCompare(b?.name ?? '')) } }).catch(() => undefined);
  return (
    <section>
      <p id="followers">{ticket.followers.map((member) => member?.name ?? '-').join(' ')}</p>
      <button id="reverse" onClick={reverse}>reverse</button>
      <button id="filter" onClick={filter}>filter</button>
      <button id="slice" onClick={slice}>slice</button>
      <button id="sort" onClick={sort}>sort</button>
    </section>
  );
}
`;

// A connection whose nodes are a union, read by its edges and by its nodes: no reply is on screen
// before one is inserted, so what a reply shows is what the query selects on AgentReply.
for (const [file, list, items] of [
  ['Edges', 'edges', '.edges.map((edge) => edge.node)'],
  ['Nodes', 'nodes', '.nodes'],
] as const) {
  FILES[`${file}.tsx`] = `import { startMutation, startQuery, temporaryId, type TimelineItem } from './graphql';

function Entry({ item }: { item: TimelineItem }) {
  if (item.__typename === 'SystemEvent') return <li>event {item.text}</li>;
  if (item.__typename === 'AgentReply') return <li>{item.author.name} replied: {item.body} ({item.attachments.length})</li>;
  return <li>{item.author.name}: {item.body}</li>;
}

export function ${file}({ id }: { id: string }) {
  const query = startQuery();
  const mutation = startMutation();
  const ticket = query.ticket({ id });
  const viewer = query.viewer;
  const send = () =>
    mutation.reply({ ticketId: id, body: 'On it' }, {
      insert: { into: ticket!.activity({ first: 20 }), at: 'end', value: { __typename: 'AgentReply', id: temporaryId(), body: 'On it', author: viewer, attachments: [] } },
    }).catch(() => undefined);
  return ticket ? (
    <section>
      <p id="me">{viewer.name}</p>
      <ul id="${list}">{ticket.activity({ first: 20 })${items}.map((item) => <Entry key={item.id} item={item} />)}</ul>
      <button id="send" onClick={send}>send</button>
    </section>
  ) : null;
}
`;
}

// A reply with a field of a union, inserted into a timeline whose rows are all of other members: it is built
// to what the query selects on the member its field holds (a Member here), or shows null.
FILES['Handoff.tsx'] = `import { startMutation, startQuery, temporaryId, type TimelineItem } from './graphql';

function Entry({ item }: { item: TimelineItem }) {
  if (item.__typename === 'SystemEvent') return <li>event {item.text}</li>;
  if (item.__typename === 'CustomerMessage') return <li>{item.body}</li>;
  const to = item.handoff?.__typename === 'Member' ? item.handoff.name : item.handoff?.__typename === 'Customer' ? \`customer \${item.handoff.name}\` : 'nobody';
  return <li>{item.body} to {to}</li>;
}

export function Handoff({ id }: { id: string }) {
  const query = startQuery();
  const mutation = startMutation();
  const ticket = query.ticket({ id });
  const viewer = query.viewer;
  const take = (mine: boolean) =>
    mutation.reply({ ticketId: id, body: mine ? 'Mine' : 'Open' }, {
      insert: {
        into: ticket!.timeline({ first: 7 }),
        at: 'end',
        value: { __typename: 'AgentReply', id: temporaryId(), body: mine ? 'Mine' : 'Open', author: viewer, attachments: [], handoff: mine ? viewer : null },
      },
    }).catch(() => undefined);
  return ticket ? (
    <section>
      <p id="me">{viewer.name}</p>
      <ul id="timeline">{ticket.timeline({ first: 7 }).map((item) => <Entry key={item.id} item={item} />)}</ul>
      <button id="mine" onClick={() => take(true)}>mine</button>
      <button id="open" onClick={() => take(false)}>open</button>
    </section>
  ) : null;
}
`;

// Values written as conditions between objects with other fields, and a patch of two tickets: this screen reads the ids of
// the watchers, the other one their names, which only the other one's own items have.
FILES['Arms.tsx'] = `import { startMutation, startQuery } from './graphql';

function Names({ id }: { id: string }) {
  const ticket = startQuery().ticket({ id });
  return <p id="names">{ticket?.watchers.map((member) => member.name).join(' ')}</p>;
}

export function Arms({ id }: { id: string }) {
  const query = startQuery();
  const mutation = startMutation();
  const ticket = query.ticket({ id });
  if (!ticket) return null;
  const change = (first: boolean) =>
    mutation.rearrangeFollowers({ ticketId: id }, {
      optimistic: first ? { id, watchers: ticket.watchers.filter((member) => member.id !== 'm2') } : { id, followers: ticket.followers.toReversed() },
    }).catch(() => undefined);
  const patch = () =>
    mutation.markNotificationsRead({
      patch: [{ __typename: 'Ticket', id, watchers: ticket.watchers.filter((member) => member.id !== 'm2') }, { __typename: 'Ticket', id: 'other', subject: 'x' }],
    }).catch(() => undefined);
  const rename = (first: boolean) =>
    mutation.rearrangeFollowers({ ticketId: id }, {
      optimistic: { id, desk: first ? { lead: { id: 'm2', name: 'Maxine' } } : { deputy: { id: 'm1', name: 'Miriam' } } },
    }).catch(() => undefined);
  return (
    <section>
      <p id="ids">{ticket.watchers.map((member) => member.id).join(' ')}</p>
      <p id="followers">{ticket.followers.map((member) => member?.id ?? '-').join(' ')}</p>
      <Names id={id} />
      <button id="watchers" onClick={() => change(true)}>watchers</button>
      <button id="reverse" onClick={() => change(false)}>followers</button>
      <button id="patch" onClick={patch}>patch</button>
      <button id="lead" onClick={() => rename(true)}>lead</button>
      <button id="deputy" onClick={() => rename(false)}>deputy</button>
    </section>
  );
}
`;

/** Calls the compiler reports, beside the help desk: a mutation's options where its arguments go, a list it cannot see the items of. */
const BROKEN: Record<string, string> = {
  'Wrong.tsx': `import { startMutation, startQuery } from './graphql';

export function Wrong() {
  const query = startQuery();
  const mutation = startMutation();
  const unread = query.notifications.filter((notification) => !notification.read);
  return () => mutation.markNotificationsRead({}, { optimistic: unread.map((notification) => ({ __typename: 'Notification' as const, id: notification.id, read: true })) });
}
`,
  // A list of objects without key fields is written whole, and the compiler has to see its items: not through Array.from.
  'Steps.tsx': `import { startMutation, startQuery } from './graphql';

export function Steps({ id }: { id: string }) {
  const ticket = startQuery().ticket({ id });
  const mutation = startMutation();
  return () => mutation.reorderSteps({ ticketId: id }, { optimistic: { id, steps: Array.from(ticket!.steps) } });
}
`,
};

const setups = new Map<BackendName, Promise<Awaited<ReturnType<typeof project>>>>();
const setup = (backend: BackendName) => {
  let built = setups.get(backend);
  if (!built) setups.set(backend, (built = project(backend, FILES, BROKEN)));
  return built;
};

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe.each<BackendName>(['typescript', 'tsrs'])('optimistic values, compiled (%s)', (backend) => {
  let built: Awaited<ReturnType<typeof project>>;
  beforeAll(async () => {
    built = await setup(backend);
  }, compileLimit(13));

  async function mount(entry: string, component: string, props: Record<string, unknown>) {
    const { Provider } = await import('../src/preact.ts');
    const state = serverState();
    const api = await server(state);
    const module = await built.load<Record<string, (props: unknown) => unknown>>(entry);
    const root = window.document.createElement('div');
    await act(() =>
      render(
        h(
          Provider,
          { value: api.client },
          h(Suspense as never, { fallback: h('p', null, 'Loading') }, h(module[component] as never, props)),
        ),
        root as never,
      ),
    );
    const text = (id: string) => root.querySelector(`#${id}`)?.textContent ?? '';
    const click = (id: string) =>
      act(() => void (root.querySelector(`#${id}`) as unknown as { click(): void }).click());
    return { state, api, root, text, click, unmount: () => act(() => render(null, root as never)) };
  }

  it('compiles the help desk without diagnostics', () => {
    expect(
      built.diagnostics
        .filter((diagnostic) => !(diagnostic.file.split('/').pop()! in BROKEN))
        .map(
          (diagnostic) =>
            `${diagnostic.file.split('/').pop()}:${diagnostic.line} ${diagnostic.code} ${diagnostic.message}`,
        ),
    ).toEqual([]);
  });

  it("shows an inserted reply with its list of attachments while the mutation runs, then the server's", async () => {
    const view = await mount('Conversation.js', 'Conversation', { id: 't1' });
    await until(() => expect(view.text('timeline')).toBe('Kim: Help [fire.jpg 3]event opened'));
    await view.click('send');
    // Before the server answers: the reply, built to what the timeline reads of an AgentReply, with its two attachments.
    await until(() =>
      expect(view.text('timeline')).toBe('Kim: Help [fire.jpg 3]event openedMia: On it [log.txt 12] [shot.png 40]'),
    );
    await view.api.answer();
    await until(() => expect(view.state.replies).toBe(1));
    await until(() =>
      expect(view.text('timeline')).toBe('Kim: Help [fire.jpg 3]event openedMia: On it [log.txt 12] [shot.png 40]'),
    );
    // With no attachments: an empty list, shown at once too; taken back when the mutation fails.
    await view.click('plain');
    await until(() => expect(view.text('timeline')).toContain('Mia: Thanks'));
    await view.api.answer(true);
    await until(() => expect(view.text('timeline')).not.toContain('Mia: Thanks'));
    await view.unmount();
  });

  it('shows an inserted row with a field of a union in a list whose rows are all of other members, by what the query selects on its member', async () => {
    const view = await mount('Handoff.js', 'Handoff', { id: 't1' });
    await until(() => expect(view.text('timeline')).toBe('Helpevent opened'));
    await view.click('mine');
    await until(() => expect(view.text('timeline')).toBe('Helpevent openedMine to Mia'));
    await view.api.answer();
    await until(() => expect(view.state.replies).toBe(1));
    // The server's reply hands the ticket to nobody.
    await until(() => expect(view.text('timeline')).toBe('Helpevent openedMine to nobody'));
    await view.click('open');
    await until(() => expect(view.text('timeline')).toBe('Helpevent openedMine to nobodyOpen to nobody'));
    await view.api.answer(true);
    await until(() => expect(view.text('timeline')).toBe('Helpevent openedMine to nobody'));
    await view.unmount();
  });

  it('reports a mutation call with its options where the arguments go, and runs the call written as the help says', async () => {
    const wrong = {
      diagnostics: built.diagnostics.filter((diagnostic) => diagnostic.file.split('/').pop()! in BROKEN),
    };
    expect(
      wrong.diagnostics.map((diagnostic) => [
        diagnostic.file.split('/').pop(),
        diagnostic.code,
        diagnostic.line,
        diagnostic.help?.split('\n')[0],
      ]),
    ).toEqual([
      [
        'Steps.tsx',
        'TACTIQL1074',
        6,
        'Write the list as a list literal or xs.map((x) => ({ ... })): it replaces the list whole:',
      ],
      ['Wrong.tsx', 'TACTIQL1032', 7, 'Pass only the options to a mutation without arguments:'],
    ]);
    expect(wrong.diagnostics.find((diagnostic) => diagnostic.code === 'TACTIQL1074')?.message).toMatch(
      /^Write "steps" in .* as a list the compiler can see the items of/,
    );
    // Bell calls it with its options only: the value shows before the server answers.
    const view = await mount('Bell.js', 'Bell', {});
    await until(() => expect(view.text('unread')).toBe('2 unread'));
    await view.click('read');
    await until(() => expect(view.text('unread')).toBe('0 unread'));
    await view.api.answer();
    await until(() => expect(view.state.notifications.every((notification) => notification.read)).toBe(true));
    await view.unmount();
  });

  it('adds an entry to a list whose items nothing reads but its length, while the mutation runs', async () => {
    const view = await mount('Count.js', 'Count', { id: 't1' });
    await until(() => expect(view.text('count')).toBe('2 entries'));
    await view.click('send');
    await until(() => expect(view.text('count')).toBe('3 entries'));
    await view.api.answer(true);
    await until(() => expect(view.text('count')).toBe('2 entries'));
    await view.click('send');
    await until(() => expect(view.text('count')).toBe('3 entries'));
    await view.api.answer();
    await until(() => expect(view.state.replies).toBe(1));
    await until(() => expect(view.text('count')).toBe('3 entries'));
    await view.unmount();
  });

  it.each(['Edges', 'Nodes'])(
    'shows a reply inserted into a connection whose nodes are a union, read by its %s, with no reply on screen yet',
    async (file) => {
      const list = file.toLowerCase();
      const view = await mount(`${file}.js`, file, { id: 't1' });
      await until(() => expect(view.text(list)).toBe('Kim: Helpevent opened'));
      await view.click('send');
      await until(() => expect(view.text(list)).toBe('Kim: Helpevent openedMia replied: On it (0)'));
      await view.api.answer(true);
      await until(() => expect(view.text(list)).toBe('Kim: Helpevent opened'));
      await view.click('send');
      await until(() => expect(view.text(list)).toBe('Kim: Helpevent openedMia replied: On it (0)'));
      await view.api.answer();
      await until(() => expect(view.state.replies).toBe(1));
      await until(() => expect(view.text(list)).toBe('Kim: Helpevent openedMia replied: On it (0)'));
      await view.unmount();
    },
  );

  it('shows a list patched from itself, one removed or all reordered, in each query from its own items, and takes it back when the mutation fails', async () => {
    const view = await mount('Watchers.js', 'Watchers', { id: 't1' });
    await until(() => expect([view.text('names'), view.text('ids')]).toEqual(['Mia Max', 'm1 m2']));
    await view.click('unwatch');
    await until(() => expect([view.text('names'), view.text('ids')]).toEqual(['Mia', 'm1']));
    await view.api.answer(true);
    await until(() => expect([view.text('names'), view.text('ids')]).toEqual(['Mia Max', 'm1 m2']));
    await view.click('reorder');
    await until(() => expect([view.text('names'), view.text('ids')]).toEqual(['Max Mia', 'm2 m1']));
    await view.api.answer();
    await until(() => expect(view.state.ticket.watchers.map((member) => member.id)).toEqual(['m2', 'm1']));
    await until(() => expect([view.text('names'), view.text('ids')]).toEqual(['Max Mia', 'm2 m1']));
    await view.unmount();
  });

  it('shows a list of nullable items written from itself, its nulls in their places, reversed, filtered, sliced or sorted', async () => {
    const view = await mount('Followers.js', 'Followers', { id: 't1' });
    await until(() => expect(view.text('followers')).toBe('Mia - Max'));
    for (const [button, shown] of [
      ['reverse', 'Max - Mia'],
      ['filter', '- Max'],
      ['slice', 'Mia -'],
      ['sort', '- Max Mia'],
    ] as const) {
      await view.click(button);
      await until(() => expect(view.text('followers'), button).toBe(shown));
      // The server refuses: the list as it was.
      await view.api.answer(true);
      await until(() => expect(view.text('followers'), button).toBe('Mia - Max'));
    }
    await view.unmount();
  });

  it('marks every unread notification read at once from a mapped typed patch, and takes all of it back when the mutation fails', async () => {
    const view = await mount('Bell.js', 'Bell', {});
    await until(() => expect(view.text('unread')).toBe('2 unread'));
    await view.click('read');
    // Before the server answers: both notifications the map named show as read.
    await until(() => expect(view.text('unread')).toBe('0 unread'));
    expect(view.text('list')).toBe('new ticketreplyold');
    await view.api.answer(true);
    await until(() => expect(view.text('unread')).toBe('2 unread'));
    expect(view.text('list')).toBe('new ticket *reply *old');
    // An empty list changes nothing while it runs.
    await view.click('none');
    await view.api.answer(true);
    expect(view.text('unread')).toBe('2 unread');
    // The same object twice: the last value written shows (n1 read, not unread).
    await view.click('twice');
    await until(() => expect(view.text('list')).toBe('new ticketreply *old'));
    await view.api.answer(true);
    await until(() => expect(view.text('list')).toBe('new ticket *reply *old'));
    // Mapped again, this time answered: the server's values stay.
    await view.click('read');
    await until(() => expect(view.text('unread')).toBe('0 unread'));
    await view.api.answer();
    await until(() => expect(view.state.notifications.every((notification) => notification.read)).toBe(true));
    await until(() => expect(view.text('unread')).toBe('0 unread'));
    await view.unmount();
  });

  it("shows what each arm of a value writes, and each object of a patch, on another screen from that screen's own objects", async () => {
    const view = await mount('Arms.js', 'Arms', { id: 't1' });
    const names = 'Mia Max';
    await until(() => expect(view.text('names')).toBe(names));
    for (const [button, shown, followers] of [
      ['watchers', 'Mia', 'm1 - m2'],
      ['reverse', names, 'm2 - m1'],
      ['patch', 'Mia', 'm1 - m2'],
      ['lead', 'Mia Maxine', 'm1 - m2'],
      ['deputy', 'Miriam Max', 'm1 - m2'],
    ] as const) {
      await view.click(button);
      await until(() =>
        expect([button, view.text('names'), view.text('followers')]).toEqual([button, shown, followers]),
      );
      await view.api.answer(true);
      await until(() => expect([button, view.text('names')]).toEqual([button, names]));
    }
    await view.unmount();
  });

  it('shows the arm of a conditional value the call has: a nested object, null, or nothing at all', async () => {
    const view = await mount('Assign.js', 'Assign', { id: 't1' });
    await until(() => expect(view.text('assignee')).toBe('Max'));
    await view.click('mia');
    // Before the server answers: the literal arm.
    await until(() => expect(view.text('assignee')).toBe('Mia'));
    await view.api.answer();
    await until(() => expect(view.state.ticket.assignee?.name).toBe('Mia'));
    // The null arm clears it at once; taken back when the mutation fails.
    await view.click('clear');
    await until(() => expect(view.text('assignee')).toBe('nobody'));
    await view.api.answer(true);
    await until(() => expect(view.text('assignee')).toBe('Mia'));
    // The whole value null: nothing shows until the server answers.
    const warnings: unknown[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => void warnings.push(args);
    try {
      await view.click('quiet');
      expect(view.text('assignee')).toBe('Mia');
      await view.api.answer();
      await until(() => expect(view.state.ticket.assignee).toBe(null));
      await until(() => expect(view.text('assignee')).toBe('nobody'));
    } finally {
      console.warn = warn;
    }
    expect(warnings).toEqual([]);
    await view.unmount();
  });
});
