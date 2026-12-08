/**
 * What is asked again after a mutation: the places a query can hold each keyed type
 * (`open`, `reads` in its artifact), and the compiler's version of the run-time rule that
 * `nogql print <mutation>` prints, on the help desk fixture.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { afterMutation, afterMutationLines, Compiler, compactPlaces, resolveConfig, type BackendName, type LinkedOperation } from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'helpdesk');
const file = (name: string) => join(root, 'src', name);

describe.each<BackendName>(['typescript', 'tsrs'])('what is asked again after a mutation, on %s', (backend) => {
  let compiler: Compiler;
  let operations: readonly LinkedOperation[];
  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
    operations = compiler.check().operations;
  }, 240_000);
  afterAll(() => compiler.close());

  const places = (name: string) => compactPlaces(operations.find((operation) => operation.name === name)!.places!);
  const artifact = (module: string, name: string) => {
    const code = compiler.transform(file(module))!.code!;
    const line = code.split('\n')[0]!;
    const start = line.indexOf(`const $nogql_${name} = `) + `const $nogql_${name} = `.length;
    return JSON.parse(line.slice(start, line.indexOf('};', start) + 1)) as Record<string, unknown>;
  };
  const after = (mutation: string) => {
    const linked = operations.find((operation) => operation.name === mutation)!;
    const queries = operations.filter((operation) => operation.kind === 'query');
    const rows = afterMutation(linked.entities, linked.typenames, queries);
    return { rows, lines: afterMutationLines('setStatus', rows, queries.length - rows.length) };
  };

  it('compiles the fixture without errors', () => {
    expect(compiler.check().diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([]);
  });

  it('a root list is open; a root object by its key is anchored, with what is read there', () => {
    expect(places('places_QueueQuery')).toEqual({ open: ['[Ticket]'] });
    // `ticket(id:)`: the ticket, and what it links to through fields without arguments, are anchored.
    expect(places('TicketPageQuery')).toEqual({
      reads: { Customer: ['company', 'name'], Member: ['name'], Ticket: ['assignee', 'customer', 'number', 'priority', 'status', 'subject'] },
    });
    // `viewer` takes no arguments: what it holds is a link from the root, open.
    expect(places('ViewerBadgeQuery')).toEqual({ open: ['Member'] });
  });

  it('marks what the patch never writes: a field with arguments, a list of objects, an object without key fields', () => {
    expect(places('TimelineQuery')).toEqual({ open: ['[TimelineEvent]'], reads: { Ticket: ['timeline(first:)'] } });
    // A list under the anchored ticket is open; a link under the anchored assignee stays anchored.
    expect(places('places_WatchersQuery')).toEqual({
      open: ['[Member]'],
      reads: { Member: ['assignedTicket'], Ticket: ['address{}', 'assignee', 'internalNote', 'subject', 'watchers[]'] },
    });
  });

  it('a link under a list item, or from an object nothing anchors, is open', () => {
    expect(places('BellMenuQuery')).toEqual({ open: ['[Notification]', 'Ticket'] });
    expect(places('places_AssignedQuery')).toEqual({ open: ['Member', 'Ticket'] });
  });

  it("a feed's items are a list, through its edges", () => {
    expect(places('places_TicketFeed_feedPagesQuery')).toEqual({ open: ['[Ticket]'] });
  });

  it('a fragment spread into a list and under a ticket by id: open and anchored, each where it is', () => {
    // TicketRow reads subject and updatedAt; the list's items also read the assignee's name.
    expect(places('places_PinnedQuery')).toEqual({ open: ['Member', '[Ticket]'], reads: { Ticket: ['subject', 'updatedAt'] } });
  });

  it('an interface by key is anchored per type it can be; a union in a list is open per type', () => {
    expect(places('places_FoundQuery')).toEqual({ open: ['[Customer]', '[Ticket]'], reads: { Member: ['name'], Ticket: ['subject'] } });
  });

  it('writes the lists into the artifact, next to typenames, and nothing for a mutation', () => {
    expect(artifact('TicketPage.tsx', 'TicketPageQuery')).toMatchObject({
      typenames: ['Customer', 'Member', 'Ticket'],
      reads: { Customer: ['company', 'name'], Member: ['name'], Ticket: ['assignee', 'customer', 'number', 'priority', 'status', 'subject'] },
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
        "#   TicketPageQuery: patched (asked again when the result moves Ticket.assignee or Ticket.customer to an object it has only the key of)",
        "#   TimelineQuery: asked again when it holds the ticket: reads Ticket.timeline(first:)",
        "#   ViewerBadgeQuery: asked again: link to Member from Query",
        "#   places_QueueQuery: asked again: list of Ticket",
        "#   places_PinnedQuery: asked again: link to Member from Ticket",
        "#   places_PinnedQuery: asked again: list of Ticket",
        "#   places_WatchersQuery: asked again: list of Member",
        "#   places_WatchersQuery: asked again when it holds the ticket: reads Ticket.address{}",
        "#   places_WatchersQuery: asked again when it holds the ticket: reads Ticket.watchers[]",
        "#   places_AssignedQuery: asked again: link to Member from Query",
        "#   places_AssignedQuery: asked again: link to Ticket from Member",
        "#   places_TicketFeed_feedPagesQuery: asked again: list of Ticket",
        "#   places_FoundQuery: asked again: list of Customer",
        "#   places_FoundQuery: asked again: list of Ticket",
        "# note, about a possible future rule where links in a result do not count as returned:",
        "#   ViewerBadgeQuery: Member is only linked from the result",
      ]
    `);
  });
});
