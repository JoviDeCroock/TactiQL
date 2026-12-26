/**
 * A help desk server for the scenarios of what is asked again after a mutation
 * (`refetch-rule.ts`): tickets with an assignee, a customer and a timeline, behind a real
 * GraphQL executor. The server answers from its state when a request arrives; `hold` keeps
 * an answer back until the test releases it. The artifacts are written as the compiler writes
 * them, `open` and `reads` included (the compiler's own are tested in its refetch-rule test).
 */
import { Client, cacheExchange, fetchExchange, type Exchange } from '@urql/core';
import { buildSchema, execute, parse } from 'graphql';
import type { CompiledDefinition } from '../src/client.ts';
import type { OperationArtifact } from '../src/index.ts';

/** The help desk's schema; the compiler's fixture `patch-print` compiles against the same text. */
export const helpdeskSDL = `
  type Query {
    viewer(run: Int): Member!
    ticket(id: ID!, run: Int): Ticket
    openTicket(id: ID!, status: String!, run: Int): Ticket
    tickets(run: Int): [Ticket!]!
    "How many tickets are open: a value of the root, which a patch writes as { __typename: 'Query', openCount }."
    openCount: Int!
    "Nothing: what a query that reads only the root sends its run in."
    ping(run: Int): Boolean
  }
  type Member { id: ID! name: String! assignedTicket: Ticket contact: Contact manager: Member }
  type Comment { id: ID! text: String! ticket: Ticket! }
  type Person { id: ID! name: String! }
  type Company { id: ID! name: String! domain: String! }
  union Contact = Person | Company
  type Customer { id: ID! name: String! }
  type Event { id: ID! text: String! }
  type Ticket {
    id: ID!
    subject: String!
    status: String!
    internalNote: String
    assignee: Member
    customer: Customer!
    contact: Contact
    timeline(first: Int!): [Event!]!
    comments: [Comment!]!
    commentCount: Int!
  }
  type StatusPayload { ticket: Ticket }
  union Touched = Ticket | Customer
  type Mutation {
    setStatus(id: ID!, status: String!): Ticket!
    setStatusPayload(id: ID!, status: String!): StatusPayload!
    assign(id: ID!, member: ID): Ticket!
    closeAll: [Ticket!]!
    touch(id: ID!): Touched
    markRead(id: ID!): Boolean!
    switchContact(id: ID!, to: ID): Ticket!
    addComment(ticket: ID!, text: String!): Comment!
    addCommentToTicket(ticket: ID!, text: String!): Ticket!
    deleteTicket(id: ID!): Ticket
    "Closes a ticket: a mutation that returns a scalar."
    close(id: ID!): Boolean!
  }
`;
const schema = buildSchema(helpdeskSDL);

interface Ticket {
  id: string;
  subject: string;
  status: string;
  internalNote: string;
  assignee: string | null;
  customer: string;
  /** A Person (`p…`) or a Company (`co…`), or none. */
  contact: string | null;
  events: string[];
  /** Comment ids, oldest first (see `comments`). */
  comments?: string[];
}

interface Request {
  operation: string;
  variables: Record<string, unknown>;
  /** Mutations that had answered when this request arrived. */
  after: number;
}

export function helpdeskServer() {
  const server = {
    members: new Map([
      ['m1', 'Ada'],
      ['m2', 'Grace'],
      ['m3', 'Pat'],
    ]),
    /** Each member's manager: Ada has none, Grace's is Pat. */
    managers: new Map<string, string | null>([
      ['m1', null],
      ['m2', 'm3'],
      ['m3', null],
    ]),
    customers: new Map([['c1', 'Acme']]),
    tickets: [
      {
        id: 't1',
        subject: 'Printer',
        status: 'OPEN',
        internalNote: 'vip',
        assignee: 'm1',
        customer: 'c1',
        contact: 'p1',
        events: ['opened'],
      },
      {
        id: 't2',
        subject: 'Login',
        status: 'OPEN',
        internalNote: '-',
        assignee: 'm2',
        customer: 'c1',
        contact: null,
        events: ['opened'],
      },
    ] as Ticket[],
    /** Each member's contact: Ada's is a person, Grace's a company. */
    memberContacts: new Map<string, string | null>([
      ['m1', 'p1'],
      ['m2', 'co1'],
    ]),
    /** Each comment's text: t1 has c1. */
    comments: new Map([['c1', 'first']]),
    /** Ids `addComment` gives: c2, c3, ... */
    commentSerial: 1,
    /** The ticket assigned to the viewer (m1). */
    assigned: 't1',
    /** Tickets whose status `setStatus` leaves as it is. */
    locked: new Set<string>(),
    requests: [] as Request[],
    answered: 0,
    /** Holds the answer to a request until the promise it returns resolves. */
    hold: (_request: Request): Promise<void> | undefined => undefined,
    /** Answers a request with an error and no data. */
    fail: (_request: Request): boolean => false,
    /** A client of the server: the cache given (urql's document cache), or the exchanges before `fetchExchange`. */
    client(exchange: Exchange | readonly Exchange[] = cacheExchange): Client {
      return new Client({
        url: 'http://localhost/graphql',
        exchanges: [...(Array.isArray(exchange) ? exchange : [exchange]), fetchExchange],
        fetch,
        preferGetMethod: false,
      });
    },
    /** Requests of an operation that arrived after `answered` mutations had answered. */
    after(operation: string, answered = 1) {
      return server.requests.filter((request) => request.operation === operation && request.after >= answered);
    },
  };
  const contact = (id: string | null | undefined) =>
    !id
      ? null
      : id.startsWith('co')
        ? { __typename: 'Company', id, name: 'Acme', domain: 'acme.test' }
        : { __typename: 'Person', id, name: 'Lin' };
  const member = (id: string | null) =>
    id
      ? {
          __typename: 'Member',
          id,
          name: server.members.get(id),
          assignedTicket: () => ticket(server.assigned),
          contact: contact(server.memberContacts.get(id)),
          manager: () => member(server.managers.get(id) ?? null),
        }
      : null;
  const ticket = (id: string) => {
    const found = server.tickets.find((each) => each.id === id);
    if (!found) return null;
    return {
      __typename: 'Ticket',
      ...found,
      assignee: member(found.assignee),
      customer: { __typename: 'Customer', id: found.customer, name: server.customers.get(found.customer) },
      contact: contact(found.contact),
      commentCount: (found.comments ?? (found.id === 't1' ? ['c1'] : [])).length,
      comments: (found.comments ?? (found.id === 't1' ? ['c1'] : [])).map((each) => ({
        __typename: 'Comment',
        id: each,
        text: server.comments.get(each),
        ticket: () => ticket(id),
      })),
      timeline: ({ first }: { first: number }) =>
        found.events.slice(0, first).map((text, index) => ({ __typename: 'Event', id: `${id}e${index}`, text })),
    };
  };
  const setStatus = ({ id, status }: { id: string; status: string }) => {
    const found = server.tickets.find((each) => each.id === id)!;
    if (!server.locked.has(id)) {
      found.status = status;
      found.events.push(`status ${status}`);
    }
    return ticket(id);
  };
  /** A new comment, last in the ticket's list. */
  const addComment = (id: string, text: string) => {
    const found = server.tickets.find((each) => each.id === id)!;
    const comment = `c${++server.commentSerial}`;
    server.comments.set(comment, text);
    found.comments = [...(found.comments ?? (id === 't1' ? ['c1'] : [])), comment];
    return { __typename: 'Comment', id: comment, text, ticket: () => ticket(id) };
  };
  const rootValue = {
    viewer: () => member('m1'),
    ticket: ({ id }: { id: string }) => ticket(id),
    openTicket: ({ id, status }: { id: string; status: string }) =>
      server.tickets.find((each) => each.id === id)?.status === status ? ticket(id) : null,
    tickets: () => server.tickets.map((each) => ticket(each.id)),
    openCount: () => server.tickets.filter((each) => each.status === 'OPEN').length,
    ping: () => true,
    close: ({ id }: { id: string }) => (setStatus({ id, status: 'CLOSED' }), true),
    setStatus,
    setStatusPayload: (args: { id: string; status: string }) => ({
      __typename: 'StatusPayload',
      ticket: setStatus(args),
    }),
    assign: ({ id, member: to }: { id: string; member: string | null }) => {
      server.tickets.find((each) => each.id === id)!.assignee = to;
      return ticket(id);
    },
    closeAll: () => server.tickets.map((each) => setStatus({ id: each.id, status: 'CLOSED' })),
    touch: ({ id }: { id: string }) => {
      const found = server.tickets.find((each) => each.id === id)!;
      found.subject = `${found.subject}!`;
      return ticket(id);
    },
    markRead: () => true,
    addComment: ({ ticket: id, text }: { ticket: string; text: string }) => addComment(id, text),
    addCommentToTicket: ({ ticket: id, text }: { ticket: string; text: string }) => (addComment(id, text), ticket(id)),
    deleteTicket: ({ id }: { id: string }) => {
      const found = ticket(id);
      server.tickets = server.tickets.filter((each) => each.id !== id);
      return found;
    },
    switchContact: ({ id, to }: { id: string; to: string | null }) => {
      server.tickets.find((each) => each.id === id)!.contact = to;
      return ticket(id);
    },
  };
  const fetch = async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as {
      query: string;
      operationName: string;
      variables?: Record<string, unknown>;
    };
    const request: Request = { operation: body.operationName, variables: body.variables ?? {}, after: server.answered };
    server.requests.push(request);
    const mutation = body.query.trimStart().startsWith('mutation');
    const hold = server.hold(request);
    const result = server.fail(request)
      ? { data: null, errors: [{ message: 'The server is down' }] }
      : JSON.parse(
          JSON.stringify(
            await execute({ schema, document: parse(body.query), rootValue, variableValues: request.variables }),
          ),
        );
    await new Promise((resolve) => setTimeout(resolve, 5));
    await hold;
    if (mutation) server.answered++;
    return Response.json(result);
  };
  return server;
}

const query = (name: string, document: string, more: Partial<OperationArtifact>): OperationArtifact => ({
  kind: 'query',
  name,
  id: name,
  document,
  ...more,
});
const mutation = (name: string, document: string, more: Partial<OperationArtifact>): OperationArtifact => ({
  kind: 'mutation',
  name,
  id: name,
  document,
  ...more,
});

const PERSON = '__typename id name';
/** `ticket(id:)` with its assignee's and customer's names: everything it reads is anchored. */
export const ticketQuery = query(
  'TicketQuery',
  `query TicketQuery($id: ID!, $run: Int) { ticket(id: $id, run: $run) { __typename id subject status assignee { ${PERSON} } customer { ${PERSON} } } }`,
  {
    typenames: ['Customer', 'Member', 'Ticket'],
    reads: { Customer: ['name'], Member: ['name'], Ticket: ['assignee', 'customer', 'status', 'subject'] },
  },
);
/** The same ticket and its internal note, which no mutation here selects. */
export const noteQuery = query(
  'NoteQuery',
  'query NoteQuery($id: ID!, $run: Int) { ticket(id: $id, run: $run) { __typename id status internalNote } }',
  { typenames: ['Ticket'], reads: { Ticket: ['internalNote', 'status'] } },
);
/** The ticket's timeline: a field with arguments. */
/** `defineQuery((query, id: string) => query.ticket({ id }))`, over one of the help desk's ticket queries. */
export const byId = (artifact: OperationArtifact): CompiledDefinition => ({
  artifact,
  arity: 1,
  variables: (id) => [{ id }, id],
  read: (data) => (data as { ticket: unknown }).ticket,
});

export const timelineQuery = query(
  'TimelineQuery',
  'query TimelineQuery($id: ID!, $run: Int) { ticket(id: $id, run: $run) { __typename id timeline_1a2b3c4d: timeline(first: 100) { __typename id text } } }',
  { typenames: ['Event', 'Ticket'], open: ['[Event]'], reads: { Ticket: ['timeline(first:)'] } },
);
/** Every ticket: a list. */
export const ticketsQuery = query(
  'TicketsQuery',
  'query TicketsQuery($run: Int) { tickets(run: $run) { __typename id subject status } }',
  { typenames: ['Ticket'], open: ['[Ticket]'] },
);
/** The viewer and the ticket assigned to them: links from an object nothing anchors. */
export const assignedQuery = query(
  'AssignedQuery',
  'query AssignedQuery($run: Int) { viewer(run: $run) { __typename id name assignedTicket { __typename id subject status } } }',
  { typenames: ['Member', 'Ticket'], open: ['Member', 'Ticket'] },
);
/** The viewer's name: a link to a member from the root, nothing else. */
export const viewerQuery = query(
  'ViewerQuery',
  'query ViewerQuery($run: Int) { viewer(run: $run) { __typename id name } }',
  { typenames: ['Member'], open: ['Member'] },
);
/** The ticket query as compiled before the lists: asked again as before. */
export const ticketQueryUnlisted = query(
  'UnlistedQuery',
  ticketQuery.document!.replace(/TicketQuery/g, 'UnlistedQuery'),
  { typenames: ticketQuery.typenames },
);

/** The ticket's contact, a union: the query reads the company's domain too. */
const CONTACT = 'contact { __typename ... on Person { id name } ... on Company { id name domain } }';
export const contactQuery = query(
  'ContactQuery',
  `query ContactQuery($id: ID!, $run: Int) { ticket(id: $id, run: $run) { __typename id ${CONTACT} } }`,
  {
    typenames: ['Company', 'Person', 'Ticket'],
    reads: { Company: ['domain', 'name'], Person: ['name'], Ticket: ['contact'] },
  },
);
/** The ticket's assignee with the assignee's contact: a union one link further. */
export const assigneeContactQuery = query(
  'AssigneeContactQuery',
  `query AssigneeContactQuery($id: ID!, $run: Int) { ticket(id: $id, run: $run) { __typename id assignee { __typename id name ${CONTACT} } } }`,
  {
    typenames: ['Company', 'Member', 'Person', 'Ticket'],
    reads: { Company: ['domain', 'name'], Member: ['contact', 'name'], Person: ['name'], Ticket: ['assignee'] },
  },
);

/** The open ticket by id: `openTicket(id:, status: "OPEN")` answers null once it is not open. */
export const openTicketQuery = query(
  'OpenTicketQuery',
  'query OpenTicketQuery($id: ID!, $run: Int) { openTicket(id: $id, status: "OPEN", run: $run) { __typename id status } }',
  { typenames: ['Ticket'], open: ['Ticket openTicket(run:status:)'] },
);
/** The assignee and the assignee's manager: a link of a link. */
export const managerQuery = query(
  'ManagerQuery',
  `query ManagerQuery($id: ID!, $run: Int) { ticket(id: $id, run: $run) { __typename id assignee { ${PERSON} manager { ${PERSON} } } } }`,
  { typenames: ['Member', 'Ticket'], reads: { Member: ['manager', 'name'], Ticket: ['assignee'] } },
);

const TICKET = 'id subject status assignee { __typename id } customer { __typename id }';
const TICKET_FIELDS = ['assignee', 'customer', 'id', 'status', 'subject'];
/** What the compiler lists for a result's objects: the ticket completed for other queries, its links by their keys. */
const ENTITIES = {
  Ticket: { keys: ['id'], fields: TICKET_FIELDS },
  Member: { keys: ['id'], fields: [] },
  Customer: { keys: ['id'], fields: [] },
};

export const setStatus = mutation(
  'SetStatus',
  `mutation SetStatus($id: ID!, $status: String!) { setStatus(id: $id, status: $status) { __typename ${TICKET} } }`,
  { typenames: ['Customer', 'Member', 'Ticket'], entities: ENTITIES },
);
/** The same, with `optimistic: { id, status }`. */
export const setStatusOptimistic = {
  ...setStatus,
  name: 'SetStatusOptimistic',
  id: 'SetStatusOptimistic',
  optimistic: { keys: { Ticket: ['id'] } },
};
export const setStatusPayload = mutation(
  'SetStatusPayload',
  `mutation SetStatusPayload($id: ID!, $status: String!) { setStatusPayload(id: $id, status: $status) { __typename ticket { __typename ${TICKET} } } }`,
  { typenames: ['Customer', 'Member', 'StatusPayload', 'Ticket'], entities: ENTITIES },
);
export const assign = mutation(
  'Assign',
  `mutation Assign($id: ID!, $member: ID) { assign(id: $id, member: $member) { __typename ${TICKET} } }`,
  { typenames: ['Customer', 'Member', 'Ticket'], entities: ENTITIES },
);
/** The same, selecting the new assignee's name. */
export const assignNamed = mutation(
  'AssignNamed',
  `mutation AssignNamed($id: ID!, $member: ID) { assign(id: $id, member: $member) { __typename ${TICKET.replace('assignee { __typename id }', `assignee { ${PERSON} }`)} } }`,
  {
    typenames: ['Customer', 'Member', 'Ticket'],
    entities: { ...ENTITIES, Member: { keys: ['id'], fields: ['name'] } },
  },
);
export const closeAll = mutation('CloseAll', `mutation CloseAll { closeAll { __typename ${TICKET} } }`, {
  typenames: ['Customer', 'Member', 'Ticket'],
  entities: ENTITIES,
});
export const touch = mutation(
  'Touch',
  `mutation Touch($id: ID!) { touch(id: $id) { __typename ... on Ticket { ${TICKET} } ... on Customer { id name } } }`,
  {
    typenames: ['Customer', 'Member', 'Ticket'],
    entities: { ...ENTITIES, Customer: { keys: ['id'], fields: ['name'] } },
  },
);
/** The result carries the new contact's id and name: not a company's domain. */
const SHORT_CONTACT = 'contact { __typename ... on Person { id name } ... on Company { id name } }';
const CONTACT_ENTITIES = { Person: { keys: ['id'], fields: ['name'] }, Company: { keys: ['id'], fields: ['name'] } };
export const switchContact = mutation(
  'SwitchContact',
  `mutation SwitchContact($id: ID!, $to: ID) { switchContact(id: $id, to: $to) { __typename id ${SHORT_CONTACT} } }`,
  {
    typenames: ['Company', 'Person', 'Ticket'],
    entities: { Ticket: { keys: ['id'], fields: ['contact', 'id'] }, ...CONTACT_ENTITIES },
  },
);
/** The same, with `optimistic: { id, contact: { __typename, id, name } }`. */
export const switchContactOptimistic = {
  ...switchContact,
  name: 'SwitchContactOptimistic',
  id: 'SwitchContactOptimistic',
  document: switchContact.document!.replace('SwitchContact', 'SwitchContactOptimistic'),
  optimistic: { keys: { Ticket: ['id'] }, fields: { contact: { keys: { Person: ['id'], Company: ['id'] } } } },
};
/** `assign` with the new assignee's name and contact (a company's id and name). */
export const assignWithContact = mutation(
  'AssignWithContact',
  `mutation AssignWithContact($id: ID!, $member: ID) { assign(id: $id, member: $member) { __typename id assignee { __typename id name ${SHORT_CONTACT} } } }`,
  {
    typenames: ['Company', 'Member', 'Person', 'Ticket'],
    entities: {
      Ticket: { keys: ['id'], fields: ['assignee', 'id'] },
      Member: { keys: ['id'], fields: ['contact', 'name'] },
      ...CONTACT_ENTITIES,
    },
  },
);
/** `assign` with the new assignee's name and their manager by id only. */
export const assignWithManager = mutation(
  'AssignWithManager',
  `mutation AssignWithManager($id: ID!, $member: ID) { assign(id: $id, member: $member) { __typename id assignee { ${PERSON} manager { __typename id } } } }`,
  {
    typenames: ['Member', 'Ticket'],
    entities: {
      Ticket: { keys: ['id'], fields: ['assignee', 'id'] },
      Member: { keys: ['id'], fields: ['manager', 'name'] },
    },
  },
);
/** A ticket's comments: a list of a keyed object by key, which the compiler writes with its place. */
export const commentsQuery = query(
  'CommentsQuery',
  'query CommentsQuery($id: ID!, $run: Int) { ticket(id: $id, run: $run) { __typename id status comments { __typename id text } } }',
  {
    typenames: ['Comment', 'Ticket'],
    open: ['[Comment] Ticket.comments'],
    reads: { Ticket: ['comments[]', 'status'] },
  },
);
const COMMENT_ENTITIES = { Comment: { keys: ['id'], fields: ['text'] }, Ticket: { keys: ['id'], fields: ['status'] } };
/** `mutation.addComment({ ticket, text }, { insert: { into: ticket.comments, value } })`: the result is the comment. */
export const addComment = mutation(
  'AddComment',
  'mutation AddComment($ticket: ID!, $text: String!) { addComment(ticket: $ticket, text: $text) { __typename id text } }',
  { typenames: ['Comment'], entities: COMMENT_ENTITIES },
);
/** The same, with the ticket the comment belongs to by its key. */
export const addCommentLinked = mutation(
  'AddCommentLinked',
  'mutation AddCommentLinked($ticket: ID!, $text: String!) { addComment(ticket: $ticket, text: $text) { __typename id text ticket { __typename id } } }',
  {
    typenames: ['Comment', 'Ticket'],
    entities: { Comment: { keys: ['id'], fields: ['text', 'ticket'] }, Ticket: { keys: ['id'], fields: [] } },
  },
);
/** The same, returning the ticket with the whole list. */
export const addCommentToTicket = mutation(
  'AddCommentToTicket',
  'mutation AddCommentToTicket($ticket: ID!, $text: String!) { addCommentToTicket(ticket: $ticket, text: $text) { __typename id status comments { __typename id text } } }',
  { typenames: ['Comment', 'Ticket'], entities: COMMENT_ENTITIES },
);
/** `mutation.deleteTicket({ id }, { remove: ticket })`: the result names the ticket by its key. */
export const deleteTicket = mutation(
  'DeleteTicket',
  'mutation DeleteTicket($id: ID!) { deleteTicket(id: $id) { __typename id } }',
  { typenames: ['Ticket'], entities: ENTITIES },
);
export const markRead = mutation('MarkRead', 'mutation MarkRead($id: ID!) { markRead(id: $id) }', {});

/** A ticket's comment count: a field no mutation here selects but one, which `patch` writes. */
export const commentCountQuery = query(
  'CommentCountQuery',
  'query CommentCountQuery($id: ID!, $run: Int) { ticket(id: $id, run: $run) { __typename id commentCount } }',
  { typenames: ['Ticket'], reads: { Ticket: ['commentCount'] } },
);
/** How many tickets are open: the root's own value, no object (`ping` carries the run). */
export const openCountQuery = query(
  'OpenCountQuery',
  'query OpenCountQuery($run: Int) { openCount ping(run: $run) }',
  {},
);
/** `addCommentToTicket` selecting the ticket's comment count: the result carries what a patch of it writes. */
export const addCommentToTicketCounted = mutation(
  'AddCommentToTicketCounted',
  'mutation AddCommentToTicketCounted($ticket: ID!, $text: String!) { addCommentToTicket(ticket: $ticket, text: $text) { __typename id status commentCount comments { __typename id text } } }',
  {
    typenames: ['Comment', 'Ticket'],
    entities: {
      Comment: { keys: ['id'], fields: ['text'] },
      Ticket: { keys: ['id'], fields: ['commentCount', 'status'] },
    },
  },
);
export const close = mutation('Close', 'mutation Close($id: ID!) { close(id: $id) }', {});

/** What the compiler writes for `patch`: the objects it names by type and key fields, the root by its type. */
export const PATCH = { keys: {}, typed: { Ticket: { keys: { Ticket: ['id'] } }, Query: { keys: { Query: [] } } } };
/** A mutation as compiled with a `patch` in its call. */
export const patched = (artifact: OperationArtifact): OperationArtifact => ({ ...artifact, patch: PATCH });
