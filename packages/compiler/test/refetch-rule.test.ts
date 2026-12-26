/**
 * What is asked again after a mutation: the places a query can hold each keyed type
 * (`open`, `reads` in its artifact), and the compiler's version of the run-time rule that
 * `tactiql print <mutation>` prints, on the help desk fixture.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  carriedTypes,
  wholeLists,
  insertedAt,
  mutationResultTypes,
  namedResultTypes,
} from '../src/link/query-places.ts';
import { laterMountLine, insertReasons, insertTargets, patchAsks } from '../src/link/list-asks.ts';
import { afterMutationGraphcache, mutationAsks, refetchLines } from '../src/link/refetch-rule.ts';
import {
  afterMutation,
  afterMutationLines,
  Compiler,
  compactPlaces,
  pagedArguments,
  queryPlaces,
  resolveConfig,
  SchemaModel,
  type BackendName,
  type LinkedOperation,
} from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'helpdesk');
const file = (name: string) => join(root, 'src', name);

describe.each<BackendName>(['typescript', 'tsrs'])('what is asked again after a mutation, on %s', (backend) => {
  let compiler: Compiler;
  let operations: readonly LinkedOperation[];
  beforeAll(async () => {
    compiler = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', backend, mutationResults: 'shared' }),
    );
    operations = compiler.check().operations;
  });
  afterAll(() => compiler.close());

  const places = (name: string) => compactPlaces(operations.find((operation) => operation.name === name)!.places!);
  const artifact = (module: string, name: string) => {
    const code = compiler.transform(file(module))!.code!;
    const line = code.split('\n')[0]!;
    const start = line.indexOf(`const $tactiql_${name} = `) + `const $tactiql_${name} = `.length;
    return JSON.parse(line.slice(start, line.indexOf('};', start) + 1)) as Record<string, unknown>;
  };
  const after = (mutation: string) => {
    const linked = operations.find((operation) => operation.name === mutation)!;
    const queries = operations.filter((operation) => operation.kind === 'query');
    const rows = afterMutation(
      linked.entities,
      linked.typenames,
      queries,
      linked.directResultTypes,
      linked.namedResultTypes,
      linked.abstractResultTypes,
      compiler.itemFields(queries),
    );
    return { rows, lines: afterMutationLines('setStatus', rows, queries.length - rows.length) };
  };

  it('compiles the fixture without errors', () => {
    expect(compiler.check().diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([]);
  });

  it('a root list is open; a root object by its key is anchored, with what is read there', () => {
    expect(places('places_QueueQuery')).toEqual({ open: ['[Ticket]'] });
    // `ticket(id:)`: the ticket, and what it links to through fields without arguments, are anchored.
    expect(places('TicketPageQuery')).toEqual({
      reads: {
        Customer: ['company', 'name'],
        Member: ['name'],
        Ticket: ['assignee', 'customer', 'number', 'priority', 'status', 'subject'],
      },
    });
    // `viewer` takes no arguments: what it holds is a link from the root, open.
    expect(places('ViewerBadgeQuery')).toEqual({ open: ['Member from Query.viewer'] });
  });

  it('marks what the patch never writes: a field with arguments, a list of objects, an object without key fields', () => {
    expect(places('TimelineQuery')).toEqual({ open: ['[TimelineEvent]'], reads: { Ticket: ['timeline(first:)'] } });
    // A list under the anchored ticket is open; a link under the anchored assignee stays anchored.
    expect(places('places_WatchersQuery')).toEqual({
      open: ['[Member] Ticket.watchers'],
      reads: { Member: ['assignedTicket'], Ticket: ['address{}', 'assignee', 'internalNote', 'subject', 'watchers[]'] },
    });
  });

  it('a link under a list item, or from an object nothing anchors, is open', () => {
    expect(places('BellMenuQuery')).toEqual({ open: ['[Notification]', 'Ticket from Notification.ticket'] });
    expect(places('places_AssignedQuery')).toEqual({
      open: ['Member from Query.viewer', 'Ticket from Member.assignedTicket'],
    });
  });

  it("a feed's items are a list, through its edges", () => {
    expect(places('places_TicketFeed_feedPagesQuery')).toEqual({ open: ['[Ticket]'] });
  });

  it('a fragment spread into a list and under a ticket by id: open and anchored, each where it is', () => {
    // TicketRow reads subject and updatedAt; the list's items also read the assignee's name.
    expect(places('places_PinnedQuery')).toEqual({
      open: ['Member from Ticket.assignee', '[Ticket]'],
      reads: { Ticket: ['subject', 'updatedAt'] },
    });
  });

  it('an interface by key is anchored per type it can be; a union in a list is open per type', () => {
    // A Customer by key is read for nothing but its key: anchored all the same (`Customer: []`), not unknown.
    expect(places('places_FoundQuery')).toEqual({
      open: ['[Customer]', '[Ticket]'],
      reads: { Customer: [], Member: ['name'], Ticket: ['subject'] },
    });
  });

  it('writes the lists into the artifact, next to typenames, and nothing for a mutation', () => {
    expect(artifact('TicketPage.tsx', 'TicketPageQuery')).toMatchObject({
      typenames: ['Customer', 'Member', 'Ticket'],
      reads: {
        Customer: ['company', 'name'],
        Member: ['name'],
        Ticket: ['assignee', 'customer', 'number', 'priority', 'status', 'subject'],
      },
    });
    const mutation = artifact('TicketPage.tsx', 'TicketPage_close_setStatusMutation');
    expect(mutation.open).toBeUndefined();
    expect(mutation.reads).toBeUndefined();
  });

  it('prints, after setStatus, what each query of its types does, and which are asked only for a link', () => {
    const { lines } = after('TicketPage_close_setStatusMutation');
    expect(lines).toMatchInlineSnapshot(`
      [
        "# after setStatus, with urql's document cache (mounted queries):",
        "#   BellMenuQuery: asked again: link to Ticket from Notification",
        "#   TicketPageQuery: updated from the result (asked again when the result sets Ticket.assignee or Ticket.customer to another object than it has, carrying less of it than the query reads)",
        "#   TimelineQuery: asked again when it holds the ticket: reads Ticket.timeline(first:)",
        "#   ViewerBadgeQuery: asked again when the result names another Member than it holds: link to Member from Query",
        "#   places_QueueQuery: asked again: list of Ticket",
        "#   places_PinnedQuery: asked again: list of Ticket; when the result names another Member than it holds: link to Member from Ticket",
        "#   places_WatchersQuery: asked again when the result names a Member: list of Member; when it holds the ticket: reads Ticket.address{}, reads Ticket.internalNote, reads Ticket.watchers[]",
        "#   places_AssignedQuery: asked again: link to Ticket from Member; when the result names another Member than it holds: link to Member from Query",
        "#   places_TicketFeed_feedPagesQuery: asked again: list of Ticket (a feed without stableUnder: one naming assignee, customer, number, priority, status, subject would leave it alone)",
        "#   places_FoundQuery: asked again: list of Customer, list of Ticket",
        "# note, about a possible future rule where links in a result do not count as returned:",
        "#   ViewerBadgeQuery: Member only named by the result",
        "#   places_WatchersQuery: Member only named by the result (where it holds none of the objects it reads)",
      ]
    `);
  });

  it('distinguishes direct ID-only results, including lists, from nested links when predicting refetches', async () => {
    const own = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', backend, mutationResults: 'own' }),
    );
    try {
      const mutations = own.transform(file('mutations.tsx'))!.operations;
      const timeline = operations.find((operation) => operation.name === 'TimelineQuery')!;
      for (const field of ['assignTicket', 'closeAll', 'setStatusPayload']) {
        const mutation = mutations.find((operation) => operation.name.endsWith(`${field}Mutation`))!;
        expect(mutation.directResultTypes).toEqual(['Ticket']);
        expect(mutation.document).not.toContain('timeline');
        const [row] = afterMutation(mutation.entities, mutation.typenames, [timeline], mutation.directResultTypes);
        expect(row).toMatchObject({ outcome: 'asked', why: [{ rule: 'reads Ticket.timeline(first:)' }] });
        expect(row?.onlyLinked).toBeUndefined();
      }
    } finally {
      own.close();
    }
  });
});

describe('a root field anchors an object only by its key fields', () => {
  const schema = SchemaModel.fromSDL(`
    type Query {
      ticket(id: ID!): Ticket
      openTicket(id: ID!, status: String!): Ticket
      versioned(id: ID!, version: Int): Ticket
      lookup(where: TicketWhere!): Ticket
    }
    input TicketWhere { id: ID!, status: String }
    type Ticket { id: ID!, status: String!, version: Int, timeline(first: Int!): [Event!]! }
    type Event { id: ID!, text: String! }
  `);
  const keyFields = (type: string) => (type === 'Ticket' || type === 'Event' ? ['id'] : []);
  const placesOf = (document: string) => compactPlaces(queryPlaces(schema, document, keyFields));

  it('the key and another argument, even one named like a field: open, a place that can stop matching', () => {
    expect(placesOf('query A { ticket(id: "1") { __typename id status } }')).toEqual({ reads: { Ticket: ['status'] } });
    expect(placesOf('query B { openTicket(id: "1", status: "OPEN") { __typename id status } }')).toEqual({
      open: ['Ticket openTicket(status:)'],
    });
    // An argument the query does not pass still decides the answer (its default, or null).
    expect(placesOf('query C { versioned(id: "1") { __typename id status } }')).toEqual({
      open: ['Ticket versioned(version:)'],
    });
  });

  it('the key inside an input object next to other members: open, a link from the root', () => {
    expect(placesOf('query D { lookup(where: { id: "1", status: "OPEN" }) { __typename id status } }')).toEqual({
      open: ['Ticket from Query.lookup'],
    });
  });

  it('a field with arguments under an object by key is read with them: what the patch never writes', () => {
    expect(placesOf('query E { ticket(id: "1") { __typename id timeline(first: 3) { __typename id text } } }')).toEqual(
      {
        open: ['[Event]'],
        reads: { Ticket: ['timeline(first:)'] },
      },
    );
  });

  it('prints why a query whose root field filters is asked again', () => {
    const places = queryPlaces(
      schema,
      'query OpenTicketQuery { openTicket(id: "1", status: "OPEN") { __typename id status } }',
      keyFields,
    );
    const rows = afterMutation(
      { Ticket: { keys: ['id'], fields: ['status'] } },
      ['Ticket'],
      [{ name: 'OpenTicketQuery', typenames: ['Ticket'], places }],
    );
    expect(afterMutationLines('close', rows, 0)).toEqual([
      "# after close, with urql's document cache (mounted queries):",
      '#   OpenTicketQuery: asked again: openTicket(status:) may stop matching',
    ]);
  });
});

describe('the lines after a mutation', () => {
  it('say once what a link to any member of an interface or union the result may name does', () => {
    const named = (type: string, rule: string) => ({
      rule,
      type,
      when: `when the result names ${/^[AEIO]/.test(type) ? 'an' : 'a'} ${type}`,
    });
    const rows = [
      {
        query: 'IssueListQuery',
        outcome: 'asked' as const,
        why: [
          named('Bot', 'link to Bot from Issue'),
          named('Issue', 'list of Issue'),
          named('Organization', 'link to Organization from Issue'),
          named('User', 'link to User from Issue'),
        ],
      },
    ];
    expect(afterMutationLines('addComment', rows, 0)).toEqual([
      "# after addComment, with urql's document cache (mounted queries):",
      '#   IssueListQuery: asked again when the result names a Bot, an Organization or a User: link to it from Issue; when the result names an Issue: list of Issue',
    ]);
  });
});

describe('a list of objects says where it is when it is a field without arguments of a keyed object', () => {
  const schema = SchemaModel.fromSDL(`
    type Query { ticket(id: ID!): Ticket, tickets: [Ticket!]!, viewer: Member! }
    type Member { id: ID!, name: String!, comments: [Comment!]! }
    type Ticket { id: ID!, status: String!, comments: [Comment!]!, recent(first: Int!): [Comment!]!, assignee: Member, page: CommentPage! }
    type CommentPage { items: [Comment!]! }
    type Comment { id: ID!, text: String! }
  `);
  const keyFields = (type: string) => (['Ticket', 'Member', 'Comment'].includes(type) ? ['id'] : []);
  const placesOf = (document: string) => compactPlaces(queryPlaces(schema, document, keyFields)).open;

  it('the parent type and field of each such list (the run time proves a result that carries one whole), and its other open places', () => {
    expect(placesOf('query A { ticket(id: "1") { __typename id comments { __typename id text } } }')).toEqual([
      '[Comment] Ticket.comments',
    ]);
    expect(
      placesOf(
        'query B { ticket(id: "1") { __typename id comments { __typename id } assignee { __typename id comments { __typename id } } } }',
      ),
    ).toEqual(['[Comment] Member.comments', '[Comment] Ticket.comments']);
    // A link to the item type from an object nothing anchors, next to the list: both.
    expect(
      placesOf(
        'query C { ticket(id: "1") { __typename id comments { __typename id } } viewer { __typename id comments { __typename id } } }',
      ),
    ).toEqual(['[Comment] Member.comments', '[Comment] Ticket.comments', 'Member from Query.viewer']);
  });

  it('a list of the root, one with arguments, or one under an object without key fields: the type alone, never proven', () => {
    expect(placesOf('query D { tickets { __typename id } }')).toEqual(['[Ticket]']);
    expect(
      placesOf(
        'query E { ticket(id: "1") { __typename id comments { __typename id } recent(first: 2) { __typename id } } }',
      ),
    ).toEqual(['[Comment]']);
    expect(
      placesOf('query F { ticket(id: "1") { __typename id page { __typename items { __typename id } } } }'),
    ).toEqual(['[Comment]']);
  });
});

describe("a feed's pages: what its membership depends on, as far as the compiler can know", () => {
  it('the arguments of the fields down to its list, the paged one and a node(id:) on the way', () => {
    expect(
      pagedArguments(
        'query P($first: Int!, $after: String) { todoPages_1: todoPages(first: $first, after: $after, status: OPEN) { __typename edges { __typename node { __typename id } } } }',
        [['todoPages_1', 'edges']],
      ),
    ).toEqual(['after', 'first', 'status']);
    expect(
      pagedArguments(
        'query N($id: ID!, $after: String) { node(id: $id) { __typename ... on User { id todos: todoPages(first: 2, after: $after) { __typename edges { __typename node { __typename id } } } } } }',
        [['node', 'todos', 'edges']],
      ),
    ).toEqual(['after', 'first', 'id']);
  });
});

describe('tactiql print <mutation> lists feeds, with what would leave them alone', () => {
  const schema = SchemaModel.fromSDL(`
    type Query { todoPages(first: Int!, after: String, status: String): TodoConnection! }
    type Mutation { setDone(id: ID!): Todo! }
    type TodoConnection { edges: [TodoEdge!]! }
    type TodoEdge { cursor: String!, node: Todo! }
    type Todo { id: ID!, text: String!, done: Boolean!, status: String!, author: User! }
    type User { id: ID!, name: String! }
  `);
  const keyFields = (type: string) => (type === 'Todo' || type === 'User' ? ['id'] : []);
  const feed = (name: string, args: string, pagedBy: string[]) => ({
    name,
    typenames: ['Todo', 'TodoConnection', 'TodoEdge'],
    places: queryPlaces(
      schema,
      `query ${name} { todoPages(${args}) { __typename edges { __typename cursor node { __typename id text done } } } }`,
      keyFields,
    ),
    pagedBy,
  });

  it('a feed is asked for its list; its stableUnder naming what the result carries would leave it alone, unless it is paged by one', () => {
    const rows = afterMutation(
      { Todo: { keys: ['id'], fields: ['done', 'text'] } },
      ['Todo'],
      [
        feed('AllPagesQuery', 'first: 2', ['after', 'first']),
        feed('OpenPagesQuery', 'first: 2, status: "OPEN"', ['after', 'first', 'status']),
      ],
    );
    expect(afterMutationLines('setDone', rows, 0)).toEqual([
      "# after setDone, with urql's document cache (mounted queries):",
      '#   AllPagesQuery: asked again: list of Todo (a feed: left alone where its stableUnder names what of done, text the mutation changes)',
      '#   OpenPagesQuery: asked again: list of Todo (a feed: left alone where its stableUnder names what of done, text the mutation changes)',
    ]);
    const paged = afterMutation(
      { Todo: { keys: ['id'], fields: ['status'] } },
      ['Todo'],
      [feed('OpenPagesQuery', 'first: 2, status: "OPEN"', ['after', 'first', 'status'])],
    );
    expect(afterMutationLines('setStatus', paged, 0)).toEqual([
      "# after setStatus, with urql's document cache (mounted queries):",
      '#   OpenPagesQuery: asked again: list of Todo (a feed paged by status: asked whatever its stableUnder says)',
    ]);
    expect(paged[0]!.feed).toEqual({ pagedBy: ['status'] });
    expect(rows[0]!.feed).toEqual({ stableUnder: ['done', 'text'] });
  });

  it('a link from its items to an object the result only names is held as an anchored one once the items stay; one the result carries is not', () => {
    const authors = {
      ...feed('AuthorsPagesQuery', 'first: 2', ['after', 'first']),
      typenames: ['Todo', 'TodoConnection', 'TodoEdge', 'User'],
    };
    authors.places = queryPlaces(
      schema,
      'query AuthorsPagesQuery { todoPages(first: 2) { __typename edges { __typename cursor node { __typename id done author { __typename id name } } } } }',
      keyFields,
    );
    const named = afterMutation(
      { Todo: { keys: ['id'], fields: ['author', 'done'] }, User: { keys: ['id'], fields: [] } },
      ['Todo', 'User'],
      [authors],
    );
    expect(named[0]!.why.map((reason) => reason.rule)).toEqual(['list of Todo', 'link to User from Todo']);
    expect(named[0]!.feed).toEqual({ stableUnder: ['author', 'done'] });
    const carried = afterMutation(
      { Todo: { keys: ['id'], fields: ['author', 'done'] }, User: { keys: ['id'], fields: ['name'] } },
      ['Todo', 'User'],
      [authors],
    );
    expect(carried[0]!.feed).toBeUndefined();
    // A user the mutation returns itself with only its key can have changed: no stableUnder leaves the feed alone.
    const direct = afterMutation(
      { Todo: { keys: ['id'], fields: ['author', 'done'] }, User: { keys: ['id'], fields: [] } },
      ['Todo', 'User'],
      [authors],
      ['Todo', 'User'],
    );
    expect(direct[0]!.feed).toBeUndefined();
    // So can a todo returned with only its key: the feed is asked, as the run time does (`returned with only its key`).
    const keyOnly = afterMutation(
      { Todo: { keys: ['id'], fields: [] } },
      ['Todo'],
      [feed('AllPagesQuery', 'first: 2', ['after', 'first'])],
      ['Todo'],
    );
    expect(keyOnly[0]!.why.map((reason) => reason.rule)).toEqual(['list of Todo']);
    expect(keyOnly[0]!.feed).toBeUndefined();
  });

  it("a feed's stableUnder as its startPages() call writes it decides: none asks it as any list (yes), one naming each field the result carries leaves it alone where it holds the item (may)", () => {
    const result = { Todo: { keys: ['id'], fields: ['done', 'text'] } };
    const call = { entities: result, typenames: ['Todo'] };
    const declared = (stableUnder: readonly string[] | 'none' | undefined) => {
      const query = {
        ...feed('AllPagesQuery', 'first: 2', ['after', 'first']),
        ...(stableUnder ? { stableUnder } : {}),
      };
      return { row: afterMutation(result, ['Todo'], [query])[0]!, ask: mutationAsks(call, [query])[0]! };
    };
    const none = declared('none');
    expect(none.row.feed).toEqual({ stableUnder: ['done', 'text'], declared: 'none' });
    expect(none.ask).toEqual({
      query: 'AllPagesQuery',
      asked: 'yes',
      why: ['list of Todo (a feed without stableUnder: one naming done, text would leave it alone)'],
    });
    expect(declared(['done', 'text']).ask).toEqual({
      query: 'AllPagesQuery',
      asked: 'may',
      why: [
        'list of Todo (a feed whose stableUnder names done, text: asked when the result has an item the feed has not loaded)',
      ],
    });
    expect(declared(['done']).ask).toEqual({
      query: 'AllPagesQuery',
      asked: 'may',
      why: [
        'list of Todo (a feed whose stableUnder does not name text: asked when the result has an item the feed has not loaded, or its text is not what the feed shows)',
      ],
    });
    // A stableUnder the compiler cannot read: as before.
    expect(declared(undefined).ask.why).toEqual([
      'list of Todo (a feed: left alone where its stableUnder names what of done, text the mutation changes)',
    ]);
  });

  it("a query's list with the stableUnder its definition declares is decided as a feed's pages, in the words of a query", () => {
    const lists = SchemaModel.fromSDL(`
      type Query { todos(limit: Int, status: String): [Todo!]! }
      type Mutation { setDone(id: ID!): Todo! }
      type Todo { id: ID!, text: String!, done: Boolean! }
    `);
    const result = { Todo: { keys: ['id'], fields: ['done', 'text'] } };
    const call = { entities: result, typenames: ['Todo'] };
    const list = (stableUnder: readonly string[] | undefined, listedBy: readonly string[] | undefined) => ({
      name: 'ListQuery',
      typenames: ['Todo'],
      places: queryPlaces(lists, 'query ListQuery { todos(limit: 5) { __typename id text done } }', keyFields),
      ...(stableUnder ? { stableUnder, listedBy } : {}),
    });
    expect(afterMutation(result, ['Todo'], [list(['done', 'text'], ['limit'])])[0]!.feed).toEqual({
      stableUnder: ['done', 'text'],
      declared: ['done', 'text'],
      list: true,
    });
    expect(mutationAsks(call, [list(['done', 'text'], ['limit'])])[0]).toEqual({
      query: 'ListQuery',
      asked: 'may',
      why: [
        'list of Todo (a query whose stableUnder names done, text: asked when the result has an item its list does not hold)',
      ],
    });
    expect(mutationAsks(call, [list(['done'], ['limit'])])[0]!.why).toEqual([
      'list of Todo (a query whose stableUnder does not name text: asked when the result has an item its list does not hold, or its text is not what the list shows)',
    ]);
    // A field its list's field takes as an argument: asked whatever stableUnder says.
    const filtered = afterMutation(result, ['Todo'], [list(['done', 'text'], ['done', 'limit'])]);
    expect(filtered[0]!.feed).toEqual({ pagedBy: ['done'], list: true });
    expect(afterMutationLines('setDone', filtered, 0)[1]).toBe(
      '#   ListQuery: asked again: list of Todo (a query whose list is filtered by done: asked whatever its stableUnder says)',
    );
    expect(mutationAsks(call, [list(['done', 'text'], ['done', 'limit'])])[0]).toEqual({
      query: 'ListQuery',
      asked: 'yes',
      why: ['list of Todo'],
    });
    // Without one: any list, as before.
    expect(mutationAsks(call, [list(undefined, undefined)])[0]).toEqual({
      query: 'ListQuery',
      asked: 'yes',
      why: ['list of Todo'],
    });
  });

  it('a type every result names (a non-null link of what it returns) is asked for whatever the data; a nullable one when the result names one', () => {
    const document = 'mutation M { setDone(id: "t1") { __typename id done author { __typename id } } }';
    const entities = { Todo: { keys: ['id'], fields: ['author', 'done'] }, User: { keys: ['id'], fields: [] } };
    expect(namedResultTypes(schema, document, entities)).toEqual(['User']);
    expect(
      namedResultTypes(
        schema,
        'mutation M { setDone(id: "t1") { __typename id author @include(if: false) { __typename id } } }',
        entities,
      ),
    ).toEqual([]);
    const nullable = SchemaModel.fromSDL(`
      type Query { todo(id: ID!): Todo }
      type Mutation { setDone(id: ID!): Todo! }
      type Todo { id: ID!, done: Boolean!, author: User, team: [User!]! }
      type User { id: ID!, name: String! }
    `);
    expect(
      namedResultTypes(
        nullable,
        'mutation M { setDone(id: "t1") { __typename id author { __typename id } team { __typename id } } }',
        entities,
      ),
    ).toEqual([]);
    const authors = {
      ...feed('AuthorsPagesQuery', 'first: 2', ['after', 'first']),
      typenames: ['Todo', 'TodoConnection', 'TodoEdge', 'User'],
    };
    authors.places = queryPlaces(
      schema,
      'query AuthorsPagesQuery { viewer: todoPages(first: 1) { __typename edges { __typename node { __typename id author { __typename id name } } } } }',
      keyFields,
    );
    // The result carries the author's name: it says something of the user, wherever it is.
    const named = { Todo: entities.Todo, User: { keys: ['id'], fields: ['name'] } };
    const reasons = (types: readonly string[], given = named) =>
      afterMutation(given, ['Todo', 'User'], [authors], ['Todo'], types)[0]!.why.map(
        (reason) => `${reason.when ?? ''}${reason.rule}`,
      );
    expect(reasons([])).toEqual(['list of Todo', 'when the result names a Userlink to User from Todo']);
    expect(reasons(['User'])).toEqual(['list of Todo', 'link to User from Todo']);
    // Its key alone (`author { id }`): a link moves only where the query holds another user.
    expect(reasons([], entities)).toEqual([
      'list of Todo',
      'when the result names another User than it holdslink to User from Todo',
    ]);
    expect(reasons(['User'], entities)).toEqual([
      'list of Todo',
      'when the result names another User than it holdslink to User from Todo',
    ]);
  });

  it("only the result's own types count as returned: an insert's parent object, which the call's options add, does not", () => {
    // `setDone(...) { id done }` beside `insert: { into: user.todos, ... }`: User is in the call's entities as the
    // insert's parent; the result names none (its typenames say Todo), so no link to one can move.
    const authors = {
      ...feed('AuthorsPagesQuery', 'first: 2', ['after', 'first']),
      typenames: ['Todo', 'TodoConnection', 'TodoEdge', 'User'],
    };
    authors.places = queryPlaces(
      schema,
      'query AuthorsPagesQuery { todoPages(first: 2) { __typename edges { __typename cursor node { __typename id done author { __typename id name } } } } }',
      keyFields,
    );
    const rows = afterMutation(
      { Todo: { keys: ['id'], fields: ['done'] }, User: { keys: ['id'], fields: [] } },
      ['Todo'],
      [authors],
    );
    expect(rows[0]!.why.map((reason) => reason.rule)).toEqual(['list of Todo']);
  });
});

it('finds the first returned keys through selected payload fields, lists and fragments', () => {
  const schema = SchemaModel.fromSDL(`
    type Query { queue: [Ticket!]! }
    type Mutation { update: [Payload!]! }
    type Payload { result: Change!, unrelated: Member! }
    union Change = Changed | NoChange
    type Changed { keys: [Ticket!]! }
    type NoChange { message: String }
    type Ticket { id: ID!, assignee: Member! }
    type Member { id: ID! }
  `);
  const document = `
    mutation Update { update { result { ... on Changed { ...ChangedFields } } } }
    fragment ChangedFields on Changed { affected: keys { id assignee { id } } }
  `;
  const entities = { Ticket: { keys: ['id'], fields: ['assignee'] }, Member: { keys: ['id'], fields: [] } };
  expect(mutationResultTypes(schema, document, entities)).toEqual(['Ticket']);
});

it("finds the objects that can take an inserted row's place: what the field returns, or a field of it that is no list", () => {
  const schema = SchemaModel.fromSDL(`
    type Query { todos: [Todo!]! }
    type Todo { id: ID! text: String! }
    type Payload { todo: Todo all: [Todo!]! }
    type Mutation { add: Todo! save: Payload! many: [Todo!]! done: Boolean! }
  `);
  const entities = { Todo: { keys: ['id'], fields: [] } };
  expect(carriedTypes(schema, 'mutation A { add { __typename id } }', entities)).toEqual(['Todo']);
  expect(carriedTypes(schema, 'mutation A { save { todo { __typename id } } }', entities)).toEqual(['Todo']);
  expect(carriedTypes(schema, 'mutation A { save { all { __typename id } } }', entities)).toEqual([]);
  expect(carriedTypes(schema, 'mutation A { many { __typename id } }', entities)).toEqual([]);
  expect(carriedTypes(schema, 'mutation A { done }', entities)).toEqual([]);
});

it("with refetch: false, an insert asks its list nothing where the result can take the row's place, and print says which", () => {
  const check = (extra: object) => ({
    field: 'todos',
    type: 'Todo',
    parents: ['Query'],
    key: 'todos_1',
    place: 'start' as const,
    ...extra,
  });
  const quiet = insertTargets([check({})], 'Query', undefined, () => true);
  expect(quiet).toEqual([
    {
      list: 'Query.todos',
      type: 'Todo',
      key: 'todos_1',
      quiet: 'you said refetch: false; the row is at the start until the list is next asked',
    },
  ]);
  const full = insertTargets([check({ place: 'end', first: 5 })], 'Query', undefined, () => true);
  const asked = insertTargets([check({})], 'Query', undefined, () => false);
  const call = (insertsInto: typeof quiet) => ({ refetch: { kind: 'false' as const }, inserts: true, insertsInto });
  expect(refetchLines('addTodo', call(quiet), [], [])).toEqual([
    '# after addTodo: refetch: false, so no query is asked again:',
    '#   Query.todos: not asked again: you said refetch: false; the row is at the start until the list is next asked',
  ]);
  expect(refetchLines('addTodo', call(full), [], [])).toEqual([
    '# after addTodo: refetch: false, so no query is asked again but where the list the call inserts into is asked:',
    '#   Query.todos: asked when it shows the 5 items first: 5 asks for (the row at the end would not be in its answer), else not asked again: you said refetch: false; the row is at the end until the list is next asked',
  ]);
  expect(refetchLines('addTodo', call(asked), [], [])).toEqual([
    '# after addTodo: refetch: false, so no query is asked again but where the list the call inserts into is asked:',
    "#   Query.todos: asked again: the result has no Todo to take the row's place (TACTIQL1360)",
  ]);
  const query = {
    name: 'TodosQuery',
    typenames: ['Todo'],
    document: 'query TodosQuery { todos_1: todos { __typename id } }',
  };
  expect(mutationAsks({ ...call(quiet), typenames: ['Todo'] }, [query])).toEqual([
    { query: 'TodosQuery', asked: 'no', why: [] },
  ]);
  expect(mutationAsks({ ...call(full), typenames: ['Todo'] }, [query])).toEqual([
    {
      query: 'TodosQuery',
      asked: 'may',
      why: ['inserts into Query.todos (when it shows the 5 items first: 5 asks for)'],
    },
  ]);
  expect(mutationAsks({ ...call(asked), typenames: ['Todo'] }, [query])).toEqual([
    { query: 'TodosQuery', asked: 'yes', why: ['inserts into Query.todos'] },
  ]);
  // refetch: [] asks the inserted list to confirm the row, and nothing else.
  const none = {
    refetch: { kind: 'types' as const, types: [] },
    inserts: true,
    insertsInto: insertTargets([check({})], 'Query'),
  };
  expect(refetchLines('addTodo', none, [], [])).toEqual([
    '# after addTodo: refetch: [], so the inserted list is asked to confirm the row; nothing else:',
    '#   Query.todos: asked again to confirm the row (refetch: false would leave it at insert.at)',
  ]);
  const other = { name: 'TodoQuery', typenames: ['Todo'], document: 'query TodoQuery { todo { __typename id } }' };
  expect(mutationAsks({ ...none, typenames: ['Todo'] }, [query, other]).map((ask) => ask.asked)).toEqual(['yes', 'no']);
});

it('an insert is confirmed by the object the result holds where it can: null there, the list is not asked, and print says when it is', () => {
  const schema = SchemaModel.fromSDL(`
    type Query { threads: [Thread!]! }
    type Mutation { createThread(title: String!): CreateThreadPayload!, addThread(title: String!): Thread!, importThreads: [Thread!]! }
    type CreateThreadPayload { thread: Thread, errors: [String!]! }
    type Thread { id: ID!, title: String! }
  `);
  const keys = (type: string) => (type === 'Thread' ? ['id'] : []);
  const refused = insertedAt(
    schema,
    'mutation M { createThread(title: "a") { __typename errors made: thread { __typename id title } } }',
    ['Thread'],
    keys,
  );
  expect(refused).toEqual({ Thread: { paths: [['createThread', 'made']], when: 'createThread.made is not null' } });
  // A non-null root field always has one; a list of them is not followed (the list is asked as before).
  expect(insertedAt(schema, 'mutation M { addThread(title: "a") { __typename id title } }', ['Thread'], keys)).toEqual({
    Thread: { paths: [['addThread']] },
  });
  expect(insertedAt(schema, 'mutation M { importThreads { __typename id } }', ['Thread'], keys)).toEqual({});
  const check = { field: 'threads', type: 'Thread', parents: ['Query'], key: 'threads' };
  const targets = insertTargets([check], 'Query', undefined, undefined, undefined, refused);
  expect(
    insertReasons(targets, {
      name: 'ThreadsQuery',
      typenames: ['Thread'],
      document: 'query ThreadsQuery { threads { id } }',
    }),
  ).toEqual([{ asked: 'may', why: 'inserts into Query.threads (when createThread.made is not null)' }]);
  expect(
    refetchLines(
      'createThread',
      { refetch: { kind: 'types', types: [] }, inserts: true, insertsInto: targets },
      [],
      [],
    ),
  ).toEqual([
    '# after createThread: refetch: [], so the inserted list is asked to confirm the row; nothing else:',
    '#   Query.threads: asked again to confirm the row when createThread.made is not null (refetch: false would leave it at insert.at)',
  ]);
  // refetch: false: the result has a Thread to take the row's place, so the list is not asked, null there or not.
  const quiet = insertTargets([check], 'Query', undefined, () => true, undefined, refused);
  expect(
    refetchLines('createThread', { refetch: { kind: 'false' }, inserts: true, insertsInto: quiet }, [], []),
  ).toEqual([
    '# after createThread: refetch: false, so no query is asked again:',
    '#   Query.threads: not asked again: you said refetch: false; the row is at insert.at until the list is next asked',
  ]);
});

// A mutation's result carries another query's fields only where that spares the query a
// request (urql's document cache), and at an interface or union only for the types the code
// narrows to: the print scenarios' calls (`calls.tsx`), with DetailQuery holding t1 by its id.
describe('what a mutation result carries for other queries', () => {
  const scenarios = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'print-scenarios');
  let compiler: Compiler;
  let operations: readonly LinkedOperation[];
  beforeAll(async () => {
    compiler = await Compiler.create(
      resolveConfig({ root: scenarios, schema: 'schema.graphql', backend: 'typescript', mutationResults: 'shared' }),
    );
    operations = compiler.check().operations;
  }, compileLimit(2));
  afterAll(() => compiler?.close());

  const mutation = (call: string) =>
    operations.find((operation) => operation.kind === 'mutation' && operation.name.startsWith(`calls_${call}_`))!;
  const after = (call: string) => {
    const linked = mutation(call);
    const queries = operations.filter((operation) => operation.kind === 'query');
    const rows = afterMutation(
      linked.entities,
      linked.typenames,
      queries,
      linked.directResultTypes,
      linked.namedResultTypes,
      linked.abstractResultTypes,
      compiler.itemFields(queries),
    );
    return afterMutationLines(call, rows, 0).filter(
      (line) => !line.startsWith('# after') && /DetailQuery|TodosQuery|narrow/.test(line),
    );
  };
  const carried = (call: string) =>
    (mutation(call).annotated ?? '')
      .split('\n')
      .filter((line) => line.includes('# for other queries'))
      .map((line) => line.trim().split(/\s/)[0]);

  it('carries what the query holding the todo by its id reads, not what a list reads: the list is asked again all the same', () => {
    expect(carried('plain')).toEqual(['author', 'done', 'text']);
    expect(after('plain')).toEqual([
      '#   DetailQuery: updated from the result (asked again when the result sets Todo.author to another object than it has, carrying less of it than the query reads)',
      '#   TodosQuery: asked again: list of Todo',
    ]);
  });

  it('carries it at a union where the code narrows to the todo', () => {
    expect(carried('narrowed')).toEqual(['author', 'done']);
    expect(after('narrowed')).toEqual([
      '#   DetailQuery: updated from the result (asked again when the result sets Todo.author to another object than it has, carrying less of it than the query reads)',
      '#   TodosQuery: asked again when the result names a Todo: list of Todo',
    ]);
  });

  it('carries only the keys at a union the code does not narrow, and print says how to have it updated', () => {
    expect(carried('unnarrowed')).toEqual([]);
    expect(mutation('unnarrowed').document.replace(/\s+/g, ' ')).toContain('... on Todo { __typename id }');
    expect(after('unnarrowed')).toEqual([
      '#   DetailQuery: asked again when it holds the todo: reads Todo.author, reads Todo.done, reads Todo.text',
      '#   TodosQuery: asked again when the result names a Todo: list of Todo',
      '# an interface or union in the result carries what other queries read only of the types the code narrows it to:',
      "#   DetailQuery: updated from the result where the code narrows what unnarrowed returns to Todo (`if (x.__typename === 'Todo')`)",
    ]);
  });
});

// By default a mutation selects only what its call reads: narrowing the union adds nothing for another query.
it.each([false, true])(
  'with mutationResults own, print does not say to narrow a union (Graphcache: %s)',
  async (graphcache) => {
    const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'print-scenarios');
    const compiler = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript', graphcache }),
    );
    try {
      const { operations } = compiler.check();
      const queries = operations.filter((operation) => operation.kind === 'query');
      for (const call of ['narrowed', 'unnarrowed']) {
        const linked = operations.find(
          (operation) => operation.kind === 'mutation' && operation.name.startsWith(`calls_${call}_`),
        )!;
        const { cache, rows } = compiler.afterMutation(linked, queries);
        const lines = afterMutationLines(call, rows, 0, cache).join('\n');
        expect(lines).toContain('DetailQuery: asked again when it holds the todo: reads Todo.author, reads Todo.done');
        expect(lines).not.toMatch(/narrows/);
      }
    } finally {
      compiler.close();
    }
  },
  compileLimit(2),
);

// With Graphcache the result carries what any query reads, and a query that holds an object of
// the result and selects a field the result does not carry (here: at a union the code does not
// narrow) is asked again: Graphcache keeps the old value of that field.
describe('what is asked again after a mutation with Graphcache', () => {
  const scenarios = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'print-scenarios');
  let compiler: Compiler;
  let operations: readonly LinkedOperation[];
  beforeAll(async () => {
    compiler = await Compiler.create(
      resolveConfig({
        root: scenarios,
        schema: 'schema.graphql',
        backend: 'typescript',
        graphcache: true,
        mutationResults: 'shared',
      }),
    );
    operations = compiler.check().operations;
  }, compileLimit(2));
  afterAll(() => compiler?.close());

  const after = (call: string) => {
    const linked = operations.find(
      (operation) => operation.kind === 'mutation' && operation.name.startsWith(`calls_${call}_`),
    )!;
    const queries = operations.filter((operation) => operation.kind === 'query');
    const { cache, rows } = compiler.afterMutation(linked, queries);
    return afterMutationLines(call, rows, 0, cache).filter((line) =>
      /# after|DetailQuery|TodosQuery|narrow/.test(line),
    );
  };

  it('updates from the result each query that holds the todo when the result carries what it reads (a list that is empty: asked)', () => {
    expect(after('plain')).toEqual([
      '# after plain, with Graphcache (mounted queries):',
      '#   DetailQuery: updated from the result',
      // An empty list holds nothing the result writes: Graphcache does not read it again.
      '#   TodosQuery: asked again when it holds no Todo: list of Todo',
    ]);
  });

  it('asks again each query that holds the todo when the code does not narrow the union, and says how to have it updated', () => {
    expect(after('unnarrowed')).toEqual([
      '# after unnarrowed, with Graphcache (mounted queries):',
      '#   DetailQuery: asked again when it holds the todo: reads Todo.author, reads Todo.done, reads Todo.text',
      '#   TodosQuery: asked again when it holds no Todo: list of Todo; when it holds the todo: reads Todo.done, reads Todo.text',
      '# an interface or union in the result carries what other queries read only of the types the code narrows it to:',
      "#   DetailQuery: updated from the result where the code narrows what unnarrowed returns to Todo (`if (x.__typename === 'Todo')`)",
      // The feed's pages hold todos too (Feed.tsx reads each page's nodes), seen where the runtime's types resolve.
      "#   Feed_feedPagesQuery: updated from the result where the code narrows what unnarrowed returns to Todo (`if (x.__typename === 'Todo')`)",
      "#   TodosQuery: updated from the result where the code narrows what unnarrowed returns to Todo (`if (x.__typename === 'Todo')`)",
      "#   calls_CallsQuery: updated from the result where the code narrows what unnarrowed returns to Todo (`if (x.__typename === 'Todo')`)",
    ]);
  });
});

// GitHub's shapes: `addReaction { subject { id } }` carries only the key of the issue a page
// holds, and the page reads its reactions (a list of keyless objects), its labels (a field with
// arguments), its title. A list or an object without keys the result carries whole is carried;
// a field with arguments never is.
describe('what Graphcache keeps of a returned object a query reads', () => {
  const rows = (fields: readonly string[], lists: readonly string[] = []) =>
    afterMutationGraphcache(
      { Issue: { keys: ['id'], fields: ['id', ...fields] } },
      ['AddReactionPayload', 'Issue'],
      [{ name: 'IssuePageQuery', typenames: ['Issue', 'Label'] }],
      ['Issue'],
      [],
      () => ['labels(first:)', 'reactionGroups[]', 'subject{}', 'title'],
      { lists },
    ).map(
      (row) => `${row.query}: ${row.outcome}${row.why.length ? ` ${row.why.map((each) => each.rule).join(', ')}` : ''}`,
    );

  it('asks the query that reads a field the result does not carry: its key alone carries nothing', () => {
    expect(rows([])).toEqual([
      'IssuePageQuery: asked reads Issue.labels(first:), reads Issue.reactionGroups[], reads Issue.subject{}, reads Issue.title',
    ]);
  });

  it('counts a list the result carries whole as carried; an object without keys and a field with arguments never', () => {
    expect(rows(['reactionGroups', 'subject', 'title', 'labels'], ['Issue.reactionGroups'])).toEqual([
      'IssuePageQuery: asked reads Issue.labels(first:), reads Issue.subject{}',
    ]);
    // In `fields` without being a list the result writes whole (its items have keys, or it is not one): asked, as the run time asks.
    expect(rows(['reactionGroups', 'title'])).toEqual([
      'IssuePageQuery: asked reads Issue.labels(first:), reads Issue.reactionGroups[], reads Issue.subject{}',
    ]);
  });

  // `comments[]` is a list of IssueComment and `author` a link to a User, both with keys. The
  // mutation may have added a comment or moved the link, and the cache writes only what the
  // result carries: one the result does not carry is asked, on purpose, not as a fall-through.
  const keyed = (fields: readonly string[]) =>
    afterMutationGraphcache(
      { Issue: { keys: ['id'], fields: ['id', ...fields] } },
      ['AddReactionPayload', 'Issue'],
      [{ name: 'IssuePageQuery', typenames: ['Issue', 'IssueComment', 'User'] }],
      ['Issue'],
      [],
      () => ['author', 'comments[]'],
      { lists: [] },
    ).map(
      (row) => `${row.query}: ${row.outcome}${row.why.length ? ` ${row.why.map((each) => each.rule).join(', ')}` : ''}`,
    );

  it('asks the query that reads a link or a list of objects with keys the result does not carry', () => {
    expect(keyed([])).toEqual(['IssuePageQuery: asked reads Issue.author, reads Issue.comments[]']);
  });

  it('counts a link the result carries as carried, and still asks a list of objects with keys it carries', () => {
    expect(keyed(['author'])).toEqual(['IssuePageQuery: asked reads Issue.comments[]']);
    // The patch writes the comments by key and no list of them: the run time asks it too.
    expect(keyed(['author', 'comments'])).toEqual(['IssuePageQuery: asked reads Issue.comments[]']);
  });
});

// GitHub's reaction groups have no key fields. A mutation whose result carries them whole under
// the issue (its `fields` list `reactionGroups`, as the compiler lists a list whose items every
// query reads no more of than the result selects) writes them in place of a query's: on either
// cache a query that reads only them is updated from the result.
describe('a list without keys the result carries whole', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'gh-shapes');
  let compiler: Compiler;
  let operations: readonly LinkedOperation[];
  let schema: SchemaModel;
  beforeAll(async () => {
    compiler = await Compiler.create(
      resolveConfig({
        root,
        schema: 'schema.graphql',
        backend: 'typescript',
        graphcache: false,
        mutationResults: 'shared',
      }),
    );
    operations = compiler.check().operations;
    schema = SchemaModel.fromFiles([join(root, 'schema.graphql')]);
  });
  afterAll(() => compiler.close());

  const words = (rows: readonly { query: string; outcome: string; why: readonly { rule: string }[] }[]) =>
    rows.map(
      (row) => `${row.query}: ${row.outcome}${row.why.length ? ` ${row.why.map((each) => each.rule).join(', ')}` : ''}`,
    );
  const rows = (listed: boolean) => {
    const mutation = operations.find((operation) => operation.name === 'calls_reactShown_addReactionMutation')!;
    // `subject` is a Reactable: what it selects applies to an issue and to a comment alike.
    const list = (type: string) => ({
      ...mutation.entities![type]!,
      fields: [...mutation.entities![type]!.fields, 'reactionGroups'].sort(),
    });
    const entities = listed
      ? { ...mutation.entities, Issue: list('Issue'), IssueComment: list('IssueComment') }
      : mutation.entities;
    const queries = operations.filter((operation) => operation.name === 'ReactionBarQuery');
    const whole = wholeLists(schema, mutation.document, entities);
    return {
      whole,
      document: words(
        afterMutation(
          entities,
          mutation.typenames,
          queries,
          mutation.directResultTypes,
          mutation.namedResultTypes,
          mutation.abstractResultTypes,
          compiler.itemFields(queries),
          whole,
        ),
      ),
      graphcache: words(
        afterMutationGraphcache(
          entities,
          mutation.typenames,
          queries,
          mutation.directResultTypes ?? [],
          mutation.abstractResultTypes ?? [],
          () => ['reactionGroups[]'],
          whole,
        ),
      ),
    };
  };

  it(
    'asks a query of the groups while the result does not list them as carried',
    () => {
      expect(rows(false)).toEqual({
        whole: { lists: [], only: [] },
        document: [
          'ReactionBarQuery: asked ReactionGroup has no key fields, ReactorConnection has no key fields, reads Issue.reactionGroups[]',
        ],
        graphcache: ['ReactionBarQuery: asked reads Issue.reactionGroups[]'],
      });
    },
    compileLimit(5),
  );

  it('updates it from the result on both caches once they are: the groups and what is below them are written with the list', () => {
    expect(rows(true)).toEqual({
      whole: {
        lists: ['Issue.reactionGroups', 'IssueComment.reactionGroups'],
        only: ['ReactionGroup', 'ReactorConnection'],
      },
      document: ['ReactionBarQuery: patched'],
      graphcache: ['ReactionBarQuery: patched'],
    });
  });
});

// A storefront's guest: `activeOrder` (from the root and from the customer) is null and the
// customer's `orders` empty until `addItemToOrder`, whose result is a union with the order as one
// arm, makes the order. Graphcache reads a query again only for what a result writes of objects
// it holds: `tactiql print` says such a query is asked when it shows no order at the link or in the
// list, in the words the document cache's request has. The artifact names each link by the type
// of the object it is on and its response key, where the run time looks for it null: a link read
// with two arguments is two keys, one under a list's items or an interface's member is the
// member's.
describe('a null link or an empty list, with Graphcache', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'null-links');
  const lines = async (graphcache: boolean) => {
    const compiler = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript', graphcache, mutationResults: 'shared' }),
    );
    try {
      const { operations } = compiler.check();
      const add = operations.find((operation) => operation.name === 'calls_add_addItemToOrderMutation')!;
      const after = compiler.afterMutation(
        add,
        operations.filter((operation) => operation.kind === 'query'),
      );
      return afterMutationLines('addItemToOrder', after.rows, 0, after.cache);
    } finally {
      compiler.close();
    }
  };
  const open = async () => {
    const compiler = await Compiler.create(
      resolveConfig({
        root,
        schema: 'schema.graphql',
        backend: 'typescript',
        graphcache: true,
        mutationResults: 'shared',
      }),
    );
    try {
      return Object.fromEntries(
        compiler
          .check()
          .operations.filter((operation) => operation.places)
          .map((operation) => [operation.name, compactPlaces(operation.places!).open]),
      );
    } finally {
      compiler.close();
    }
  };

  it(
    'writes each link of `open` by the type it is on and its response key',
    async () => {
      expect(await open()).toEqual({
        AccountQuery: ['Customer from Query.activeCustomer', 'Order from Customer.activeOrder'],
        ByCodeQuery: [
          'Customer from Query.activeCustomer',
          'Order from Customer.orderByCode_af175d40,Customer.orderByCode_faf217f6',
        ],
        HeaderQuery: ['Order from Query.activeOrder'],
        HistoryQuery: ['Customer from Query.activeCustomer', '[Order] Customer.orders'],
        LastQuery: ['Customer from Query.activeCustomer', 'Order from Customer.activeOrder,Customer.lastOrder'],
        MemberQuery: ['Customer from Query.me', 'Guest from Query.me', 'Order from Customer.activeOrder'],
        PlacedQuery: [
          'Customer from Query.activeCustomer',
          '[Order] Customer.orders',
          'Order from Customer.activeOrder',
        ],
        TeamQuery: ['[Customer]', 'Order from Customer.activeOrder'],
      });
    },
    compileLimit(5),
  );

  it(
    'asks a query that shows no order at a link to one or in a list of them, on both caches',
    async () => {
      expect(await lines(true)).toEqual([
        '# after addItemToOrder, with Graphcache (mounted queries):',
        '#   AccountQuery: asked again when it shows no Order at Customer.activeOrder: link to Order from Customer',
        '#   ByCodeQuery: asked again when it shows no Order at Customer.orderByCode(code:): link to Order from Customer',
        '#   HeaderQuery: asked again when it shows no Order at Query.activeOrder: link to Order from Query',
        '#   HistoryQuery: asked again when it shows no Order in Customer.orders: list of Order',
        '#   LastQuery: asked again when it shows no Order at Customer.activeOrder or Customer.lastOrder: link to Order from Customer',
        '#   MemberQuery: asked again when it shows no Order at Customer.activeOrder: link to Order from Customer',
        '#   PlacedQuery: asked again when it shows no Order in Customer.orders: list of Order; when it shows no Order at Customer.activeOrder: link to Order from Customer',
        '#   TeamQuery: asked again when it shows no Order at Customer.activeOrder: link to Order from Customer',
      ]);
      expect(await lines(false)).toEqual([
        "# after addItemToOrder, with urql's document cache (mounted queries):",
        '#   AccountQuery: asked again when the result names an Order: link to Order from Customer',
        '#   ByCodeQuery: asked again when the result names an Order: link to Order from Customer',
        '#   HeaderQuery: asked again when the result names an Order: link to Order from Query',
        '#   HistoryQuery: asked again when the result names an Order: list of Order',
        '#   LastQuery: asked again when the result names an Order: link to Order from Customer',
        '#   MemberQuery: asked again when the result names an Order: link to Order from Customer',
        '#   PlacedQuery: asked again when the result names an Order: list of Order',
        '#   TeamQuery: asked again when the result names an Order: link to Order from Customer',
      ]);
    },
    compileLimit(5),
  );

  it('leaves a link alone where the result carries the object it hangs from, with the link', () => {
    const places = queryPlacesOf({
      open: {
        Order: {
          list: false,
          lists: [],
          from: ['Customer'],
          sites: { 'Customer.activeOrder': 'Customer.activeOrder' },
          filtered: [],
        },
      },
      links: { Customer: { activeOrder: ['Order'] } },
    });
    const entities = {
      Order: { keys: ['id'], fields: ['code', 'id'] },
      Customer: { keys: ['id'], fields: ['activeOrder', 'id'] },
    };
    const query = { name: 'AccountQuery', typenames: ['Customer', 'Order'], places };
    expect(
      afterMutationGraphcache(entities, ['Customer', 'Order'], [query], ['Customer'], [], (_query, type) =>
        type === 'Customer' ? ['activeOrder', 'name'] : ['code'],
      ).map((row) => [row.query, row.outcome, row.why.map((each) => each.rule)]),
    ).toEqual([['AccountQuery', 'asked', ['reads Customer.name']]]);
    expect(
      afterMutationGraphcache({ Order: entities.Order }, ['Order'], [query], ['Order'], [], () => ['code']).map(
        (row) => [row.query, row.outcome, row.why.map((each) => each.rule)],
      ),
    ).toEqual([['AccountQuery', 'asked', ['link to Order from Customer']]]);
  });
});

/** Places as `queryPlaces` gives them, from plain lists. */
function queryPlacesOf(lists: {
  open: Record<
    string,
    { list: boolean; lists: string[]; from: string[]; sites?: Record<string, string>; filtered: string[] }
  >;
  links: Record<string, Record<string, string[]>>;
}) {
  return {
    open: new Map(
      Object.entries(lists.open).map(([type, place]) => [
        type,
        {
          list: place.list,
          lists: new Set(place.lists),
          held: new Set<string>(),
          from: new Set(place.from),
          sites: new Map(Object.entries(place.sites ?? {})),
          filtered: new Set(place.filtered),
        },
      ]),
    ),
    reads: new Map<string, Set<string>>(),
    links: new Map(Object.entries(lists.links).map(([type, fields]) => [type, new Map(Object.entries(fields))])),
  };
}

// GitHub's `addComment { subject { id } }`: `subject` is a Node, which hundreds of types can be.
describe('the line for a query mounted later', () => {
  it('counts the types the result names by key alone when there are more than a few', () => {
    const byKey = ['App', 'Bot', 'Commit', 'Gist', 'Label', 'Team'];
    expect(laterMountLine({ types: ['IssueComment', ...byKey], fields: [], keyOnly: byKey })).toEqual([
      '# a query not mounted when it succeeds that can hold IssueComment or any of 6 types the result names by key alone (tactiql print --json lists them) asks once when it next mounts with a cached result from before it',
    ]);
    expect(laterMountLine({ types: ['Team', 'Todo', 'User'], fields: [], keyOnly: ['Team', 'User'] })).toEqual([
      '# a query not mounted when it succeeds that can hold Team or Todo or User asks once when it next mounts with a cached result from before it',
    ]);
  });
});

// A field the patch writes that the result also carries: only the data says whether its reader is
// asked again (the patched object may be the one the result returns).
describe("a patch's field the result carries", () => {
  it('leaves the reader to the data, unless refetch says otherwise', () => {
    const reach = { field: 'Todo.done', queries: ['DetailQuery'], carried: true };
    expect(patchAsks(reach, {}, () => ['Todo'])).toEqual([
      {
        query: 'DetailQuery',
        asked: 'may',
        why: 'not when the patched Todo is the one the result returns: the result carries done, and its value shows; another Todo is asked',
      },
    ]);
    expect(patchAsks(reach, { refetch: { kind: 'false' } }, () => ['Todo'])).toEqual([
      { query: 'DetailQuery', asked: 'no', why: 'refetch: false' },
    ]);
    expect(patchAsks({ ...reach, carried: false }, {}, () => ['Todo'])).toEqual([
      { query: 'DetailQuery', asked: 'yes', why: 'patch writes Todo.done' },
    ]);
  });
});
