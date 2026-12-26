/**
 * `insert.into` and `remove.from` on a Relay connection as GitHub declares one (fixtures/connections:
 * `Issue.labels` a nullable `LabelConnection` of nullable `edges` and `nodes`): the connection, its
 * `nodes` and its `edges` are found by the object that holds the connection and the field's
 * arguments, as the connection and edge types have no key; a holder with no key is refused, by
 * name; a value may be query data of the row's type; an edge field insert has no value for is
 * refused; a page that reads the count or the cursors is asked again whatever refetch says.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '../src/checker/backend.ts';
import { Compiler, mutationAsks, refetchLines, resolveConfig, type LinkedOperation } from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'connections');
const COLD_START = compileLimit(12);
const scalars = { DateTime: 'string' };

describe.each<BackendName>(['typescript', 'tsrs'])('connections on %s', (backend) => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, scalars }));
    compiler.writeSchemaModule();
  }, COLD_START);
  afterAll(() => compiler.close());

  const transform = (name: string, by = compiler) => by.transform(join(root, 'src', `${name}.tsx`))!;
  const found = (name: string, by = compiler) =>
    transform(name, by).diagnostics.map(
      (diagnostic) => `${diagnostic.code}[${diagnostic.recipe}] ${diagnostic.severity} ${diagnostic.line}`,
    );

  // The list by its issue and key; its arguments and their defaults say which rows it can hold.
  const list =
    '{ parent: issue, key: "labels_d9e13e3d", type: "Label", edge: "LabelEdge", ' +
    'defaults: {"orderBy":{"field":"CREATED_AT","direction":"ASC"}}, args: {"first":10} }';

  it.each(['LabelsByConnection', 'LabelsByNodes', 'LabelsByEdges'])(
    '%s: finds the list by the issue, labels and its arguments, with no diagnostic',
    (name) => {
      const { diagnostics, code } = transform(name);
      expect(diagnostics).toEqual([]);
      // The insert (twice: query data, a literal) and the remove name the same list, through `?.nodes` / `?.edges`.
      expect(code!.split(`{ insert: { into: ${list}, value: `).length - 1).toBe(2);
      // Query data as the value: the server's object already (existing), which no result has to replace.
      expect(code).toContain(`{ insert: { into: ${list}, value: label, existing: true } }`);
      expect(code).toContain(`{ remove: { from: ${list}, value: label } }`);
      expect(code).not.toContain('?.nodes, value');
      expect(code).not.toContain('?.edges, value');
    },
  );

  it('prints the list a remove takes from, and asks the query that holds it', () => {
    const { operations } = transform('LabelsByNodes');
    const queries = operations.filter((operation) => operation.kind === 'query');
    const remove = operations.find(
      (operation) => operation.name === 'LabelsByNodes_removeLabelsFromLabelableMutation',
    ) as LinkedOperation;
    // The list is read from LabelsByNodesQuery's data where the call names it (`issue` of its startQuery()).
    expect(remove.removesFromLists).toEqual([{ list: 'Issue.labels', type: 'Label', heldBy: 'LabelsByNodesQuery' }]);
    expect(remove.counted).toBeUndefined();
    // The result names the issue only through `labelable`, a nullable Labelable: the cache's rule asks
    // when it does. The remove asks the query the list was read from whatever the result: it shows the
    // list when the call runs (the run time asks it once, `Label removed`, also when the server answers
    // labelable: null).
    expect(mutationAsks(remove, queries).find((ask) => ask.query === 'LabelsByNodesQuery')).toEqual({
      query: 'LabelsByNodesQuery',
      asked: 'yes',
      why: ['Label removed from Issue.labels'],
    });
    // Another query that can hold the list may be asked: where it holds the issue.
    const other = { ...queries.find((query) => query.name === 'LabelsByNodesQuery')!, name: 'OtherLabelsQuery' };
    expect(mutationAsks(remove, [other]).find((ask) => ask.query === 'OtherLabelsQuery')).toEqual({
      query: 'OtherLabelsQuery',
      asked: 'may',
      why: [
        'link to Issue from Repository (when the result names an Issue)',
        'Label removed from Issue.labels (when it holds the Issue the call removes from)',
      ],
    });
  });

  it('asks the list a page reads the count of beside its rows whatever refetch says (TACTIQL1363), and prints why', () => {
    const { diagnostics, operations } = transform('LabelsCounted');
    expect(diagnostics.map((diagnostic) => `${diagnostic.code}[${diagnostic.recipe}] ${diagnostic.line}`)).toEqual([
      'TACTIQL1363[leave-refetch] 21',
      'TACTIQL1363[leave-refetch] 28',
    ]);
    expect(diagnostics[1]!.message).toBe(
      'addLabelsToLabelable() inserts into issue.labels({ first: 5 })?.edges with refetch: false, but LabelsCountedQuery (LabelsCounted.tsx:16) reads ' +
        "LabelConnection.totalCount beside its rows, which the inserted row changes and the client cannot write (it shows the server's totalCount until " +
        'the server answers): the list is asked again once the mutation succeeds, whatever refetch says. Leave refetch: false out (it asks the same), ' +
        'or read totalCount where no list an insert goes into shows it.',
    );
    const insert = operations.find(
      (operation) => operation.name === 'LabelsCounted_addLabelsToLabelableMutation',
    ) as LinkedOperation;
    const remove = operations.find(
      (operation) => operation.name === 'LabelsCounted_removeLabelsFromLabelableMutation',
    ) as LinkedOperation;
    expect(insert.counted).toEqual({ insert: true });
    expect(remove.counted).toEqual({ remove: true });
    const why =
      'LabelsCountedQuery (LabelsCounted.tsx:16) reads LabelConnection.totalCount, which the inserted row changes and the client cannot write';
    expect(insert.insertsInto).toEqual([{ list: 'Issue.labels', type: 'Label', asks: why }]);
    expect(refetchLines('addLabelsToLabelable', insert, [], [])).toEqual([
      '# after addLabelsToLabelable: refetch: false, so no query is asked again but where the list the call inserts into is asked:',
      `#   Issue.labels: asked again: ${why} (TACTIQL1363)`,
    ]);
    // The insert's list is a connection with arguments (labels(first: 5)), held through its edges: print names the query that holds it.
    expect(
      mutationAsks(
        insert,
        operations.filter((operation) => operation.kind === 'query'),
      ),
    ).toEqual([
      {
        query: 'LabelsCountedQuery',
        asked: 'may',
        why: ['inserts into Issue.labels (when it holds the Issue the call inserts into)'],
      },
    ]);
    // With refetch: false only the list the remove takes from is asked: the query it is read from shows it.
    const queries = operations.filter((operation) => operation.kind === 'query');
    expect(mutationAsks(remove, queries)).toEqual([
      {
        query: 'LabelsCountedQuery',
        asked: 'yes',
        why: [`Label removed from Issue.labels: ${why.replace('inserted', 'removed')}`],
      },
    ]);
    expect(refetchLines('removeLabelsFromLabelable', remove, [], [])).toEqual([
      '# after removeLabelsFromLabelable: refetch: false, so no query is asked again but where the list the call removes from is asked:',
      `#   Issue.labels: asked again: ${why.replace('inserted', 'removed')} (TACTIQL1363)`,
    ]);
  });

  it("takes query data as the value for the server's object: refetch: false holds whatever the mutation returns (no TACTIQL1360)", () => {
    const { diagnostics, code, operations } = transform('LabelsQuiet');
    expect(diagnostics).toEqual([]);
    expect(code).toContain('value: label, existing: true }, refetch: false');
    const insert = operations.find(
      (operation) => operation.name === 'LabelsQuiet_addLabelsToLabelableMutation',
    ) as LinkedOperation;
    expect(insert.insertsInto).toEqual([{ list: 'Issue.labels', type: 'Label', quiet: expect.any(String) }]);
    expect(
      mutationAsks(
        insert,
        operations.filter((operation) => operation.kind === 'query'),
      ).filter((ask) => ask.asked !== 'no'),
    ).toEqual([]);
  });

  it('follows a const that holds the list, or the nodes a destructuring took of the connection, to its read', () => {
    const { diagnostics, code } = transform('LabelsLocal');
    expect(diagnostics).toEqual([]);
    expect(code).toContain(`{ insert: { into: ${list}, value: label, existing: true } }`);
    expect(code).toContain(`{ remove: { from: ${list}, value: label } }`);
    // The declarations stay reads of the page's query.
    expect(code).toContain('const labels = issue.labels_d9e13e3d?.nodes ?? [];');
    expect(code).toContain('const { nodes } = issue.labels_d9e13e3d ?? { nodes: [] };');
  });

  it('refuses a let, a parameter, a read on no name and arguments that are not literals, naming the declaration', () => {
    const { diagnostics } = transform('LabelsLocalErrors');
    expect(
      diagnostics.map(
        (diagnostic) => `${diagnostic.code}[${diagnostic.recipe}] ${diagnostic.line}: ${diagnostic.message}`,
      ),
    ).toEqual([
      'TACTIQL1127[derived] 17: "list" is not a list the compiler can follow, so addLabelsToLabelable() cannot insert into it: "list" is a parameter ' +
        '(line 16, "list: readonly (Label | null)[]"): which list it is depends on each caller. Write the list\'s read at the option itself, in the ' +
        'function that reads it (like into: issue.labels({ first: 10 })?.nodes).',
      'TACTIQL1127[derived] 23: "shown" is not a list the compiler can follow, so addLabelsToLabelable() cannot insert into it: "shown" is declared with ' +
        'let or var (line 12, "let shown = issue.labels({ first: 10 })?.nodes ?? []"), and assigned again at line 13: it can hold another list by the ' +
        'time the call runs. Write the read at the option itself (into: issue.labels({ first: 10 })?.nodes), or declare "shown" with const, assigned the list\'s read once.',
      'TACTIQL1127[derived] 24: "deep" holds repository?.issue({ number: 1 })?.labels({ first: 10 })?.nodes (line 14, "const deep = repository?.issue({ ' +
        'number: 1 })?.labels({ f..."), but "repository?.issue({ number: 1 })", the object "labels" is read on there, is no name the call can use again, ' +
        'so addLabelsToLabelable() cannot insert into it. Write the read at the option itself (into: repository?.issue({ number: 1 })?.labels({ first: 10 })?.nodes).',
      'TACTIQL1127[derived] 25: "sized" holds issue.labels({ first })?.nodes (line 15, "const sized = issue.labels({ first })?.nodes ?? []"), but the ' +
        'arguments of "labels" there are not literals or constants, so addLabelsToLabelable() cannot insert into it. Write the read at the option itself (into: issue.labels({ first })?.nodes).',
    ]);
  });

  it('puts each event into the list, takes each out of that list alone, and warns where a page reads the count beside the rows (TACTIQL1364)', () => {
    const live = transform('LabelsLive');
    expect(live.diagnostics).toEqual([]);
    expect(live.code).toContain(`{ insert: { into: ${list}, at: 'end' } }`);
    expect(live.code).toContain(`{ remove: { from: ${list} } }`);
    const removes = live.operations.find(
      (operation) => operation.name === 'LabelsLive_IssueLabelsLive_labelRemovedSubscription',
    ) as LinkedOperation;
    expect(removes.removesFromLists).toEqual([{ list: 'Issue.labels', type: 'Label' }]);
    // The count stays the one from before the events: named, with the two ways out; refetch: ['Label'] asks it on each event.
    expect(found('LabelsLiveCounted')).toEqual([
      'TACTIQL1364[refetch-each-event] warning 14',
      'TACTIQL1364[refetch-each-event] warning 15',
    ]);
    expect(transform('LabelsLiveCounted').diagnostics[0]!.message).toBe(
      "labelAdded() puts each event's object into issue.labels({ first: 20 })?.nodes, but LabelsLiveCounted_CountedLabels_issue (LabelsLiveCounted.tsx:19) " +
        'reads LabelConnection.totalCount beside its rows, which each event changes and the client cannot write: an event asks nothing again, so the page ' +
        'shows the totalCount from before the events until the list is next asked (a refetch, a poll, new variables). Refetch the list on each event ' +
        "(refetch: ['Label']), or read totalCount where no list the events change shows it.",
    );
  });

  it('refuses an insert into the edges of a connection whose edges have a field of their own, and says what works', () => {
    expect(found('Stargazers')).toEqual(['TACTIQL1129[edge] error 14']);
    expect(transform('Stargazers').diagnostics[0]!.message).toBe(
      'StargazersQuery (Stargazers.tsx:13) reads "starredAt" on each edge of repository.stargazers({ first: 5 }).edges, which the insert of addStar() has no value for: ' +
        "it writes the edge's node, and the rest of an edge (StargazerEdge.starredAt) is not in the value. The row cannot show until the server answers. " +
        "Give the edge's fields with the insert (insert: { into, value, edge: { starredAt: … } }), or leave insert out: the list is asked again once the " +
        'mutation succeeds, and shows the row with its edge as the server has it.',
    );
  });

  it("takes the fields of an edge's own from insert.edge, checked against those the list's edges are read with", () => {
    const { diagnostics, code } = transform('StargazersEdge');
    expect(diagnostics).toEqual([]);
    expect(code).toContain("value: viewer, existing: true, edge: { starredAt: '2026-12-12T09:00:00Z' } }");
    // By line: the edge left without a field is found once the project is linked, after the others.
    const errors = [...transform('StargazersEdgeErrors').diagnostics].sort((a, b) => a.line - b.line);
    expect(errors.map((diagnostic) => `${diagnostic.code}[${diagnostic.recipe}] ${diagnostic.line}`)).toEqual([
      'TACTIQL1129[edge] 13',
      'TACTIQL1129[edge] 14',
      'TACTIQL1129[literal] 15',
    ]);
    expect(errors[0]!.message).toBe(
      'StargazersQuery (Stargazers.tsx:13) reads "starredAt" on each edge of repository.stargazers({ first: 5 }).edges, which insert.edge of addStar() ({}) ' +
        'does not give: the row cannot show until the server answers. Add "starredAt" to edge (edge: { starredAt: … }).',
    );
    expect(errors[1]!.message).toBe(
      'insert.edge of addStar() gives "cursor", which the edge has already: its node is the value, and its cursor is its neighbour\'s until the server ' +
        "answers. Leave them out of edge: it gives the fields of the edge's own (starredAt).",
    );
  });

  it('refuses a connection of an object with no key, naming that object (TACTIQL1127)', () => {
    expect(found('Reactors')).toEqual(['TACTIQL1127[keyless] error 15']);
    expect(transform('Reactors').diagnostics[0]!.message).toBe(
      'The list "group.reactors({ first: 5 }).nodes" belongs to a ReactionGroup, and ReactionGroup has no key fields (the keyFields config, `id` by default): ' +
        'the lists of "reactors" on screen cannot be told apart from those of other ReactionGroup objects, so addReaction() cannot insert into it. ' +
        'Leave insert out: the list refreshes when the mutation returns.',
    );
  });

  it("checks query data as the value against what the list's rows read (TACTIQL1129)", () => {
    expect(found('LabelsData')).toEqual(['TACTIQL1129[data] error 17']);
    expect(transform('LabelsData').diagnostics[0]!.message).toContain(
      'label, the value addLabelsToLabelable() inserts into issue.labels({ first: 10 })?.nodes, is query data without "color", which LabelsByConnectionQuery ' +
        '(LabelsByConnection.tsx:19) reads on each item of that list',
    );
    expect(transform('LabelsData').diagnostics[0]!.message).toContain(
      'Read label.color where label comes from (so its query fetches it)',
    );
  });

  it(
    'names the holder and the config that leaves it no key (keys: { Issue: null })',
    async () => {
      const keyless = await Compiler.create(
        resolveConfig({ root, schema: 'schema.graphql', backend, scalars, keys: { Issue: null } }),
      );
      try {
        const { diagnostics } = transform('LabelsByNodes', keyless);
        expect(diagnostics.map((diagnostic) => `${diagnostic.code}[${diagnostic.recipe}] ${diagnostic.line}`)).toEqual([
          'TACTIQL1127[keyless] 14',
          'TACTIQL1126[keyless] 21',
          'TACTIQL1127[keyless] 28',
        ]);
        expect(diagnostics[0]!.message).toContain(
          'belongs to an Issue, and the config says Issue has no key (keys: { Issue: null })',
        );
        expect(diagnostics[1]!.message).toContain(
          'so removeLabelsFromLabelable() cannot remove from it. Hide the object from every list instead (remove: value)',
        );
      } finally {
        keyless.close();
      }
    },
    COLD_START,
  );
});
