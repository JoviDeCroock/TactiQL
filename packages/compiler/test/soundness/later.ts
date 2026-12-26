/** `<Later>`, and startQuery() of an object the code already has. Run by `soundness.test.ts`. */
import { expect, it } from 'vitest';
import type { Suite } from './suite.ts';

export function later(suite: Suite): void {
  const { compile, compilerOf, errors, failures, run, runProgram, setLater } = suite;

  // A component a parameter names inside <Later> is followed to both components, and each is a part, as by name
  // (was, on AN's tree alone: both reads fetched with the first part and TACTIQL1345).
  it('defers a component a parameter names inside <Later> as one rendered by name', () => {
    const result = compile('laterParameterTag.tsx');
    expect(
      result.diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`),
    ).toEqual([]);
    const each =
      result.operations.find((operation) => operation.name === 'laterParameterTag_EachLaterQuery')?.document ?? '';
    expect((each.match(/@defer/g) ?? []).length).toBe(2);
    // A part per component the parameter may be, labelled after it (AP-b afbd0d4f with AN's following).
    expect(
      result.operations
        .find((operation) => operation.name === 'laterParameterTag_EachLaterQuery')
        ?.parts?.map((part) => part.label),
    ).toEqual(['laterParameterTag_EachLater_ReadDone', 'laterParameterTag_EachLater_ReadText']);
  });

  it('<Later>: the parent renders with the first part of the response, the children of <Later> once their part came', async () => {
    const documents = Object.fromEntries(
      compile('laterParts.tsx').operations.map((operation) => [
        operation.name,
        operation.document.replace(/\s+/g, ' '),
      ]),
    );
    expect(documents).toEqual({
      laterParts_ReadOutsideQuery: expect.stringContaining(
        '...laterParts_Details_todo @defer(label: "laterParts_ReadOutside_Details")',
      ),
      laterParts_TwoSitesQuery: expect.stringContaining(
        '...laterParts_Comments_todo @defer(label: "laterParts_TwoSites_Comments") ...laterParts_Details_todo @defer(label: "laterParts_TwoSites_Details")',
      ),
      laterParts_InRowsQuery: expect.stringContaining(
        '...laterParts_Comments_todo @defer(label: "laterParts_Row_Comments")',
      ),
      laterParts_UnderConditionQuery: expect.stringContaining(
        '...laterParts_Comments_todo @include(if: $open) @defer(label: "laterParts_UnderCondition_Comments")',
      ),
      laterParts_OverlappingQuery: expect.stringContaining(
        'author { __typename name } ...laterParts_Avatar_todo @defer(label: "laterParts_Overlapping_Avatar")',
      ),
      laterParts_GuardedInsideQuery: expect.stringContaining(
        'fragment laterParts_Done_todo_6d130b6f on Todo { __typename done @include(if: $open) text }',
      ),
      // What `pending` renders: with the first part.
      laterParts_PendingReadsQuery: expect.stringContaining(
        '...laterParts_Comments_todo @defer(label: "laterParts_PendingReads_Comments") ...laterParts_Title_todo }',
      ),
      laterParts_EitherBranchQuery: expect.stringContaining(
        '...laterParts_Details_todo @include(if: $not_open) ...laterParts_Details_todo @include(if: $open) @defer(label: "laterParts_EitherBranch_Details")',
      ),
      laterParts_UnionPartQuery: expect.stringContaining(
        '...laterParts_Found_item @defer(label: "laterParts_UnionPart_Found")',
      ),
      // A feed's rows (step 2): the pages operation has the part; a nested feed's page one is the parent's, later pages the pages operation's.
      laterParts_FeedRows_feedPagesQuery: expect.stringContaining(
        'node { __typename text ...laterParts_Comments_todo @defer(label: "laterParts_FeedRows_Comments") }',
      ),
      laterParts_NestedFeedQuery: expect.stringContaining('...laterParts_Row_todo'),
      laterParts_NestedFeed_feedPagesQuery: expect.stringContaining('...laterParts_Row_todo'),
    });
    // A part that brings a field under @include: nothing tells it is in but the response being complete.
    expect(compile('laterParts.tsx').code).toContain(
      '$parts={[{ label: "laterParts_GuardedInside_Done", of: todo, has: [] }]}',
    );
    expect(compile('laterParts.tsx').diagnostics).toEqual([]);
    // What tells that a part is in: a path to each leaf it brings, not the author the first part has too.
    expect(compile('laterParts.tsx').code).toContain(
      '$parts={[{ label: "laterParts_Overlapping_Avatar", of: todo, has: [["author","avatar_b2d56369"]] }]}',
    );
    const expected: Record<string, [unknown[], unknown, unknown]> = {
      ReadOutside: [[{ id: '2' }], 'todo 2…', 'todo 2todo 2done'],
      TwoSites: [[{ id: '1' }], 'todo 1…', 'todo 1todo 1opencomment 0comment 1'],
      InRows: [[], 'todo 1…todo 2…', 'todo 1comment 0comment 1todo 2comment 0comment 1'],
      UnderCondition: [[{ id: '1', open: true }], 'todo 1…', 'todo 1comment 0comment 1'],
      Overlapping: [[{ id: '1' }], 'user 1…', 'user 1'],
      GuardedInside: [[{ id: '2', open: true }], 'todo 2…', 'todo 2todo 2done'],
      PendingReads: [[{ id: '1' }], 'todo 1', 'comment 0comment 1'],
      EitherBranch: [[{ id: '2', open: true }], '…', 'todo 2done'],
      UnionPart: [[], '…', 'todo 1user 2'],
      FeedRows: [
        [],
        'todo 1…todo 2…todo 3…',
        'todo 1comment 0comment 1todo 2comment 0comment 1todo 3comment 0comment 1',
      ],
      NestedFeed: [
        [],
        'user 0todo 01…todo 02…todo 03…',
        'user 0todo 01comment 0comment 1todo 02comment 0comment 1todo 03comment 0comment 1',
      ],
    };
    try {
      for (const [fn, [args, first, all]] of Object.entries(expected)) {
        // The oracle: with the first part only, what the parent reads is there (a read of a deferred field throws).
        setLater('first');
        expect([fn, (await runProgram('laterParts.tsx', 'laterParts.tsx', fn, ...args)).value]).toEqual([fn, first]);
        setLater('all');
        expect([fn, (await runProgram('laterParts.tsx', 'laterParts.tsx', fn, ...args)).value]).toEqual([fn, all]);
        // And it would see <Later>'s children rendered before their part came.
        setLater('leak');
        await expect(runProgram('laterParts.tsx', 'laterParts.tsx', fn, ...args), fn).rejects.toThrow(
          /"(done|text|comments_f42f3e5c|avatar_\w+)"/,
        );
      }
      setLater('first');
      expect(
        (await runProgram('laterParts.tsx', 'laterParts.tsx', 'UnderCondition', { id: '1', open: false })).value,
      ).toBe('todo 1');
      // The other branch renders Details at once: it comes with the first part.
      expect(
        (await runProgram('laterParts.tsx', 'laterParts.tsx', 'EitherBranch', { id: '2', open: false })).value,
      ).toBe('todo 2done');
    } finally {
      setLater('all');
    }
  });

  it('<Later> with its fields read elsewhere too: another module, the opposite condition, other arguments, a union, nested, a feed (QA13)', async () => {
    // QA13's coverage of the rules for parts (ex-qa13Later.tsx): each held on main at 72b29a08.
    const result = compile('laterOverlaps.tsx');
    // Title is read in another module too, and a feed row's Title by the row itself: no part, TACTIQL1345 (the feed: page one and the pages operation).
    expect(
      result.diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`),
    ).toEqual(['12:62 TACTIQL1345', '44:48 TACTIQL1345', '44:48 TACTIQL1345']);
    const documents = Object.fromEntries(
      result.operations.map((operation) => [
        operation.name.replace('laterOverlaps_', ''),
        operation.document.replace(/\s+/g, ' '),
      ]),
    );
    for (const name of ['OtherModuleQuery', 'FeedOverlapQuery', 'FeedOverlap_feedPagesQuery'])
      expect([name, documents[name]]).toEqual([name, expect.not.stringContaining('@defer')]);
    // Read outside under the opposite condition, or with other arguments: a part of its own.
    expect(documents.OppositeGuardQuery).toContain(
      '...laterOverlaps_Title_todo @include(if: $defer) @defer(label: "laterOverlaps_OppositeGuard_Title")',
    );
    expect(documents.DifferentArgumentsQuery).toContain(
      '...laterOverlaps_FewComments_todo @defer(label: "laterOverlaps_DifferentArguments_FewComments")',
    );
    // The oracle: the first part, then all of them.
    const expected: [string, unknown[], unknown, unknown][] = [
      ['OtherModule', [], ['todo 1', 'todo 1'], ['todo 1', 'todo 1']],
      ['OppositeGuard', [{ defer: true }], [false, 'pending'], [false, 'todo 1']],
      ['OppositeGuard', [{ defer: false }], ['todo 1', false], ['todo 1', false]],
      ['DifferentArguments', [], ['comment 0', 'pending'], ['comment 0', 'comment 0']],
      ['MixedUnion', [], [['todo 1', false], 'pending'], [['todo 1', false], 'todo 1user 2']],
      ['Nested', [], 'outer', 'todo 1todo 1'],
      [
        'FeedOverlap',
        [],
        [
          ['todo 01', 'todo 01'],
          ['todo 02', 'todo 02'],
          ['todo 03', 'todo 03'],
        ],
        [
          ['todo 01', 'todo 01'],
          ['todo 02', 'todo 02'],
          ['todo 03', 'todo 03'],
        ],
      ],
    ];
    try {
      for (const [fn, args, first, all] of expected) {
        setLater('first');
        expect([fn, (await runProgram('laterOverlaps.tsx', 'laterOverlaps.tsx', fn, ...args)).value]).toEqual([
          fn,
          first,
        ]);
        setLater('all');
        expect([fn, (await runProgram('laterOverlaps.tsx', 'laterOverlaps.tsx', fn, ...args)).value]).toEqual([
          fn,
          all,
        ]);
      }
    } finally {
      setLater('all');
    }
  });

  it('startQuery(todo): the component asks its object again by its key when it mounts, and reads what that selects', async () => {
    const documents = Object.fromEntries(
      compile('againByKey.tsx').operations.map((operation) => [
        operation.name,
        operation.document.replace(/\s+/g, ' '),
      ]),
    );
    expect(documents.againByKey_AuthorQuery).toBe(
      'query againByKey_AuthorQuery($id: ID!, $keyed: Boolean!) { node_ddac779b: node(id: $id) @include(if: $keyed) { __typename ... on Todo { __typename author { __typename name } done id } } } ',
    );
    // The oracle: a read of a field the second operation does not select throws; each mounted Author sends it.
    const list = await runProgram('againByKey.tsx', 'againByKey.tsx', 'List');
    expect(list.value).toBe('todo 1: user 1todo 2: user 2 done');
    expect(list.sent).toEqual([
      { operation: 'againByKey_ListQuery', variables: {} },
      { operation: 'againByKey_AuthorQuery', variables: { id: '1', keyed: true } },
      { operation: 'againByKey_AuthorQuery', variables: { id: '2', keyed: true } },
    ]);
    // Behind a guard: asked only where it shows.
    expect(
      (await runProgram('againByKey.tsx', 'againByKey.tsx', 'Shown', { id: '1' })).sent.map((each) => each.operation),
    ).toEqual(['againByKey_ShownQuery']);
    const shown = await runProgram('againByKey.tsx', 'againByKey.tsx', 'Shown', { id: '2' });
    expect([shown.value, shown.sent.map((each) => each.operation)]).toEqual([
      'todo 2todo 2: user 2 done',
      ['againByKey_ShownQuery', 'againByKey_AuthorQuery'],
    ]);
    // `startQuery(primary ?? secondary)` sends the key of the object the expression gives, not the object (QA10 #5).
    const either = await runProgram('againByKey.tsx', 'againByKey.tsx', 'Either', { first: '1', second: '2' });
    expect([either.value, either.sent.at(-1)]).toEqual([
      'user 1',
      { operation: 'againByKey_EitherAuthorQuery', variables: { id: '1', keyed: true } },
    ]);
  });

  it('the key startQuery(todo) asks by comes with the first part with keyFields off: a <Later> that brings only it defers nothing (QA13 #14)', () => {
    // Was (main at 72b29a08, this project's keyFields: false): AskedOnly spread AskedAgain's fragment, only id, with @defer.
    const { operations, diagnostics } = compile('laterAskedKey.tsx');
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '16:35 TACTIQL1345',
    ]);
    expect(diagnostics[0]!.message).toBe(
      '<Later> defers nothing in laterAskedKey_AskedOnlyQuery: everything laterAskedKey_AskedAgain_todo selects comes with the ' +
        'first part (id is the key startQuery(todo) in AskedAgain asks by: it starts its own request with it). Read the slow fields only inside <Later>, ' +
        'or render the component without <Later>.',
    );
    const document = (name: string) =>
      operations
        .find((operation) => operation.name === `laterAskedKey_${name}Query`)!
        .document.replace(/\s+/g, ' ')
        .trim();
    expect(document('AskedOnly')).toBe(
      'query laterAskedKey_AskedOnlyQuery { todo_58c353e4: todo(id: "1") { __typename ...laterAskedKey_AskedAgain_todo } } ' +
        'fragment laterAskedKey_AskedAgain_todo on Todo { __typename id }',
    );
    // With done in the part, the part stays; the key comes with the first part all the same.
    expect(document('AskedAndDone')).toContain(
      '{ __typename ...laterAskedKey_AskedAgain_todo ...laterAskedKey_Done_todo @defer(label: "laterAskedKey_AskedAndDone_Done") }',
    );
  });

  it('a guard that ran before the call that starts the query is no condition of it: read once, what follows selected (QA13 #16)', async () => {
    const { operations } = compile('guardHeldAtStart.ts');
    // No $open: the call is made only when the guard held.
    expect(operations.map((operation) => operation.variables.map((variable) => variable.name))).toEqual([
      ['id', 'keyed'],
      ['id', 'keyed'],
      [],
      [],
      ['open'],
      ['first'],
      ['ready', 'first'],
    ]);
    // A getter that says yes once, then no: the source reads it once and goes on to read text.
    const settings = () => {
      let reads = 0;
      return {
        get open() {
          return ++reads === 1;
        },
        get reads() {
          return reads;
        },
      };
    };
    for (const fn of ['usePreviousGuard', 'useTernaryGuard']) {
      const once = settings();
      const result = await run('guardHeldAtStart.ts', fn, { __typename: 'Todo', id: '1' }, once);
      expect([fn, result.value, once.reads]).toEqual([fn, 'todo 1', 1]);
    }
    const plain = settings();
    expect([(await run('guardHeldAtStart.ts', 'usePlainGuard', plain)).value, plain.reads]).toEqual(['todo 1', 1]);
    // A guard after the call runs twice, there and where the code tests it. A getter the compiler sees is no
    // variable: no, then yes, is read once and answers no.
    const flips = () => {
      let reads = 0;
      return {
        get open() {
          return ++reads > 1;
        },
        get reads() {
          return reads;
        },
      };
    };
    const toggle = flips();
    const getter = await run('guardHeldAtStart.ts', 'useGetterAfterStart', toggle);
    expect([getter.value, toggle.reads, getter.sent]).toEqual([
      null,
      1,
      [{ operation: 'guardHeldAtStart_useGetterAfterStartQuery', variables: {} }],
    ]);
    // One typed as a property is a variable: when it answers otherwise the second time, the development check throws at the read.
    await expect(run('guardHeldAtStart.ts', 'usePropertyAfterStart', flips())).rejects.toThrow(
      /was started with \$open = false. The condition around this read most likely changed/,
    );
    // A value passed for a field argument is copied into the call. A getter that may throw runs there only where the
    // code runs it: under a guard that held when the query started, as written, read once; under a later one, behind it.
    const ready = flips();
    const page = { first: 5 };
    const held = await run('guardHeldAtStart.ts', 'usePassedUnderHeldGuard', {
      get ready() {
        return !ready.open;
      },
      page,
    });
    expect([held.value, ready.reads, held.sent]).toEqual([
      5,
      1,
      [{ operation: 'guardHeldAtStart_usePassedUnderHeldGuardQuery', variables: { first: 5 } }],
    ]);
    const throwing = {
      get first(): number {
        throw new Error('no page');
      },
    };
    const later = await run('guardHeldAtStart.ts', 'usePassedUnderLaterGuard', { ready: false, page: throwing });
    expect([later.value, later.sent]).toEqual([
      0,
      [{ operation: 'guardHeldAtStart_usePassedUnderLaterGuardQuery', variables: { ready: false } }],
    ]);
  });

  it('startQuery(holder.todo) evaluates the object once, as the source does: a getter read twice would throw (QA12 #9)', async () => {
    let reads = 0;
    const holder = (id: string, order?: string[]) => ({
      get todo() {
        order?.push('object');
        if (++reads > 1) throw new Error('read the same getter again');
        return { __typename: 'Todo', id, text: `todo ${id}` };
      },
    });
    const read = await run('againObjectOnce.ts', 'useRead', holder('1'));
    expect([read.value, reads, read.sent]).toEqual([
      'todo 1',
      1,
      [{ operation: 'againObjectOnce_useReadQuery', variables: { id: '1', keyed: true } }],
    ]);
    reads = 0;
    const order: string[] = [];
    const withOptions = await run('againObjectOnce.ts', 'useReadWith', holder('2', order), order);
    expect([withOptions.value, reads, order]).toEqual(['todo 2', 1, ['object', 'options']]);
  });

  it("startQuery(object): a conditional object read once, ?? over an optional property, one hook twice; rows noted; a call's or an await's object refused (QA13)", async () => {
    // QA13's coverage (ex-qa13Again.tsx; its finding 13 withdrawn): each held on main at 72b29a08.
    let reads = 0;
    const holder = (id: string) => ({
      get todo() {
        reads++;
        return { __typename: 'Todo', id, text: `todo ${id}` };
      },
    });
    const conditional = await run('againCoverage.ts', 'useConditional', false, holder('1'), holder('2'));
    expect([conditional.value, reads]).toEqual(['todo 2', 1]);
    const todo = (id: string) => ({ __typename: 'Todo', id, text: `todo ${id}` });
    expect((await run('againCoverage.ts', 'useOptionalProperty', null, todo('2'))).value).toBe('todo 2');
    expect((await run('againCoverage.ts', 'useNarrowed', todo('3'))).value).toBe('todo 3');
    expect((await run('againCoverage.ts', 'useTwice', todo('1'), todo('2'))).value).toEqual(['todo 1', 'todo 2']);
    const result = compile('againCoverageRows.tsx');
    expect(
      compilerOf('againCoverageRows.tsx')
        .notes(result.operations)
        .map(({ code }) => code),
    ).toEqual(Array(3).fill('TACTIQL1349'));
    expect(errors('againCoverageErrors.ts')).toEqual(['6:21 TACTIQL1348', '10:21 TACTIQL1348']);
  });

  it('startQuery(item) of a union whose members all implement Node asks node(id:) with a fragment per member, and runs (QA12)', async () => {
    const { operations } = compile('againUnion.ts');
    expect(operations.map((operation) => operation.document.replace(/\s+/g, ' ').trim())).toEqual([
      'query againUnion_useLabelQuery($id: ID!, $keyed: Boolean!) { node_ddac779b: node(id: $id) @include(if: $keyed) { __typename ' +
        '... on SearchResult { __typename ... on Todo { __typename id text } ... on User { __typename id name } } } }',
    ]);
    const user = await run('againUnion.ts', 'useLabel', { __typename: 'User', id: 'u2' });
    expect([user.value, user.sent]).toEqual([
      'user 2',
      [{ operation: 'againUnion_useLabelQuery', variables: { id: 'u2', keyed: true } }],
    ]);
    expect((await run('againUnion.ts', 'useLabel', { __typename: 'Todo', id: '1' })).value).toBe('todo 1');
  });

  it('startQuery(object): an interface, a hook, two in one component, a <Later> inside, rows given by a spread (QA12)', () => {
    const result = compile('againShapes.tsx');
    expect(failures(result.diagnostics)).toEqual([]);
    const doc = (name: string) =>
      result.operations.find((operation) => operation.name === `againShapes_${name}`)!.document.replace(/\s+/g, ' ');
    expect(doc('InterfaceDetailsQuery')).toContain('node(id: $id) @include(if: $keyed) { __typename id }');
    // Two in one component: a query each, each selecting what is read of its own.
    expect(doc('CompareQuery')).toContain('... on Todo { __typename id text }');
    expect(doc('CompareQuery2')).toContain('... on Todo { __typename done id }');
    expect(doc('SpreadQuery')).toContain('...againShapes_TodoDetails_todo');
    expect(doc('useFreshQuery')).toContain('@defer(label: "againShapes_TodoDetails_Title")');
    expect(doc('ListQuery')).toContain('...againShapes_TodoDetails_todo');
    const notes = compilerOf('againShapes.tsx')
      .notes(result.operations)
      .filter(({ code }) => code === 'TACTIQL1349');
    expect(notes.map(({ message }) => message)).toEqual([
      expect.stringContaining('<TodoDetails {...{ todo }} /> renders TodoDetails for every item of todos'),
      expect.stringContaining('<TodoDetails todo={todo} /> renders TodoDetails for every item of todos'),
    ]);
  });
}
