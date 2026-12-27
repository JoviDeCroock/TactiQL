/** Feeds: nested feeds, page functions, and what is read through the pages. Run by `soundness.test.ts`. */
import { expect, it } from 'vitest';
import { provide } from './stand-ins.ts';
import type { Suite } from './suite.ts';

export function feeds(suite: Suite): void {
  const { compile, documents, run } = suite;

  it('reads page one of a nested feed from its parent and later pages through the entity, for each entity', async () => {
    const authors = await run('nestedPages.ts', 'Authors', 2, false);
    expect(authors.value).toEqual([
      ['user 1', ['todo 11', 'todo 12', 'todo 13']],
      ['user 2', ['todo 21', 'todo 22', 'todo 23']],
    ]);
    expect(authors.sent).toMatchInlineSnapshot(`
      [
        {
          "operation": "nestedPages_AuthorsQuery",
          "variables": {
            "done": false,
            "first": 2,
            "not_done": true,
          },
        },
        {
          "operation": "nestedPages_authorTodos_feedPagesQuery",
          "variables": {
            "after": "12",
            "done": false,
            "first": 2,
            "id": "u1",
            "not_done": true,
          },
        },
        {
          "operation": "nestedPages_authorTodos_feedPagesQuery",
          "variables": {
            "after": "22",
            "done": false,
            "first": 2,
            "id": "u2",
            "not_done": true,
          },
        },
      ]
    `);
    expect((await run('nestedPages.ts', 'Authors', 1, true)).value).toEqual([
      ['user 1', [false, false, false]],
      ['user 2', [false, false, false]],
    ]);
    const root = await run('nestedPages.ts', 'RootFeed', 2);
    expect(root.value).toEqual(['user 0', ['todo 1', 'todo 2', 'todo 3']]);
    expect(root.sent).toMatchInlineSnapshot(`
      [
        {
          "operation": "nestedPages_RootFeedQuery",
          "variables": {
            "size": 2,
          },
        },
        {
          "operation": "nestedPages_RootFeed_feedPagesQuery",
          "variables": {
            "after": "2",
            "size": 2,
          },
        },
      ]
    `);
  });

  it.each([
    ['Const', (value: Record<string, number>): void => void (value.first = 1)],
    ['Signal', (value: Record<string, number>): void => void (value.value = 1)],
    ['Prop', (value: Record<string, number>): void => void (value.first = 1)],
  ] as const)(
    "checks page one of a nested feed against its parent's variables and later pages against its own (%s)",
    async (name, change) => {
      /** Changes the value the page function reads just before the page `on` is read. */
      const touch = (on: number) => {
        let page = 0;
        return (value: Record<string, number>) => void (++page === on && change(value));
      };
      const fine = await run('nestedPagesAmbient.ts', name, touch(0));
      expect(fine.value).toEqual(['todo 01', 'todo 02', 'todo 03']);
      expect(fine.sent.map((sent) => sent.operation)).toEqual([
        `nestedPagesAmbient_${name}Query`,
        `nestedPagesAmbient_${name.toLowerCase()}Todos_feedPagesQuery`,
      ]);
      // Page one comes with the parent's query, which was started with the value before the change.
      await expect(run('nestedPagesAmbient.ts', name, touch(1))).rejects.toThrow(
        new RegExp(
          `"todoPages" is read from the data of nestedPagesAmbient_${name}Query at viewer with first = 1, but .* with (\\$\\w+ = )?2 for it`,
        ),
      );
      // Page two was requested with the value before the change, made before it is read.
      await expect(run('nestedPagesAmbient.ts', name, touch(2))).rejects.toThrow(
        new RegExp(
          `"todoPages" is read from the data of nestedPagesAmbient_${name.toLowerCase()}Todos_feedPagesQuery .*with first = 1, but .* with \\$(first|size) = 2 for it`,
        ),
      );
    },
  );

  it("checks page one of a nested feed reading a context against the context where the parent's query starts", async () => {
    try {
      provide(undefined);
      expect((await run('nestedPagesAmbient.ts', 'Context', () => {})).value).toEqual([
        'todo 01',
        'todo 02',
        'todo 03',
      ]);
      // A provider out of sight between the start and the reader: page one says which context.
      await expect(run('nestedPagesAmbient.ts', 'Context', () => provide({ first: 1 }))).rejects.toThrow(
        /"todoPages" is read from the data of nestedPagesAmbient_ContextQuery at viewer with first = 1, but .* with \$first = 2 for it, read from Prefs where the query starts/,
      );
    } finally {
      provide(undefined);
    }
  });

  it("fetches what a reader of a feed definition reads, page by page, and checks each page's arguments", async () => {
    const first = await run('feedDefinitions.ts', 'DefinedFeed', true, false);
    expect(first.value).toEqual({
      items: ['todo 1', 'todo 2', 'todo 3'],
      viewer: 'user 0',
      authors: ['user 1', 'user 2', 'user 3'],
    });
    // The viewer with the first page only: the condition on the page parameter is computed for each page.
    expect(first.sent.map((sent) => sent.operation)).toEqual([
      'feedDefinitions_todoFeedPagesQuery',
      'feedDefinitions_todoFeedPagesQuery',
    ]);
    expect(first.sent.map((sent) => sent.variables!.after ?? null)).toEqual([null, '2']);
    expect(Object.values(first.sent[0]!.variables!).filter((value) => typeof value === 'boolean')).toContain(true);
    expect(Object.values(first.sent[1]!.variables!).filter((value) => typeof value === 'boolean')).not.toContain(true);
    expect((await run('feedDefinitions.ts', 'DefinedFeed', false, true)).value).toEqual({
      items: [false, true, false],
      viewer: null,
      authors: ['user 1', 'user 2', 'user 3'],
    });
  });

  it('fetches what is read through the pages of startPages(), page by page', async () => {
    const cursor = await run('pages.ts', 'CursorFeed', 2, true);
    expect(cursor.value).toEqual({
      texts: ['todo 1', 'todo 2', 'todo 3'],
      viewer: 'user 0',
      authors: ['user 1', 'user 2', 'user 3'],
    });
    expect(cursor.sent).toEqual([
      { operation: 'pages_CursorFeed_feedPagesQuery', variables: { size: 2, after: null, include: true } },
      { operation: 'pages_CursorFeed_feedPagesQuery', variables: { size: 2, after: '2', include: false } },
    ]);
    expect((await run('pages.ts', 'CursorFeed', 5, false)).value).toEqual({
      texts: ['todo 1', 'todo 2', 'todo 3'],
      viewer: null,
      authors: ['user 1', 'user 2', 'user 3'],
    });
    const offsets = await run('pages.ts', 'OffsetFeed', true);
    expect(offsets.value).toEqual([false, true, false]);
    expect(offsets.sent.map((sent) => sent.variables)).toEqual([
      { offset: 0, showDone: true, not_showDone: false },
      { offset: 2, showDone: true, not_showDone: false },
    ]);
    expect((await run('pages.ts', 'OffsetFeed', false)).value).toEqual(['todo 1', 'todo 2', 'todo 3']);
  });

  it('fetches what a page function and a definition make a value of in a local, page by page', async () => {
    const joined = await run('madePages.ts', 'JoinedPages', 2);
    expect(joined.value).toEqual(['todo 1 user 1', 'todo 2 user 2', 'todo 3 user 3']);
    expect(joined.sent.map((sent) => sent.variables!.offset)).toEqual([0, 2]);
    expect((await run('madePages.ts', 'MappedPages', 2)).value).toEqual([false, true, false]);
    expect((await run('madePages.ts', 'JoinedDefinition', 2)).value).toBe('todo 1;todo 2;');
  });

  it('makes a guard read with peek() of a module-level signal an @include computed where the query starts, like .value', async () => {
    expect(compile('peekGuards.ts').diagnostics).toEqual([]);
    const { peekGuards_ShownQuery: peeked, peekGuards_ValuedQuery: valued } = documents('peekGuards.ts');
    expect(peeked).toContain('text @include(if: $showDescription)');
    expect(peeked).toContain('author @include(if: $showDescription)');
    expect(valued).toContain('text @include(if: $showDescription)');
    const on = await run('peekGuards.ts', 'Peeked', true);
    expect(on.value).toEqual(['2', 'todo 2', 'user 2']);
    expect(on.sent.map((request) => request.variables)).toEqual([{ id: '2', showDescription: true }]);
    const off = await run('peekGuards.ts', 'Peeked', false);
    expect(off.value).toEqual(['2', false, 'hidden']);
    expect(off.sent.map((request) => request.variables)).toEqual([{ id: '2', showDescription: false }]);
    expect((await run('peekGuards.ts', 'Valued', false)).value).toEqual(['3', false]);
    // A write between the start and the read widens it, as it does `.value`.
    expect(documents('peekGuards.ts').peekGuards_WrittenQuery).toMatch(/\n\s+text\n/);
    expect((await run('peekGuards.ts', 'Written', true)).value).toEqual(['1', 'todo 1']);
  });

  it('reads the pages of a feed handed to a component as a prop, page by page (review F13)', async () => {
    expect(compile('feedProps.ts').diagnostics).toEqual([]);
    const { value, sent } = await run('feedProps.ts', 'FeedAsProp');
    expect(value).toEqual([
      ['todo 01 false', 'todo 02 false', 'todo 03 false'],
      ['user 1', 'user 2', 'user 3'],
      'function',
      false,
    ]);
    expect(sent.map((request) => request.operation)).toEqual([
      'feedProps_FeedAsPropQuery',
      'feedProps_useUserFeedPagesQuery',
    ]);
  });

  it.each([
    ['At', [], 'todo 1'],
    ['Spread', [], ['todo 1']],
    ['Loop', [], ['user 1']],
    ['Reduce', [], 6],
    ['ObjectParam', [2], [[['todo 1', 'todo 2'], ['todo 3']], 'user 0']],
    ['CapturedGuard', [2, true], [['todo 1', 'todo 2', 'todo 3'], 'user 0']],
    ['CapturedGuard', [2, false], [['todo 1', 'todo 2', 'todo 3'], undefined]],
    ['HookTwoCallers', [], ['todo 1', true]],
    ['LocallyBoundGuard', [true], ['user 1', 'user 2', 'todo 3']],
    ['LocallyBoundGuard', [false], ['todo 1', 'todo 2', 'todo 3']],
    ['NextGuardOutside', [true], ['1', '2', '3']],
    ['NextGuardOutside', [false], ['1', '2', '3']],
    ['ComputedReturn', [], ['todo 1', 'todo 2', 'user 3']],
    ['ShadowedGuard', [1], ['todo 1', 'todo 2', 'todo 3']],
    ['ShadowedGuard', [0], [false, true, false]],
    ['DestructuredShadowedGuard', [1], ['todo 1', 'todo 2', 'todo 3']],
    ['ShadowedHookGuard', [0], [false, true]],
    ['CaptureViaArgument', [true], [false, true]],
    ['CapturedFragmentArg', [16], ['avatar-16', 'avatar-16', 'avatar-16']],
    ['ExtractedRest', [], ['todo 3']],
    ['ParamGuardUnknownName', [2], ['1', '2', '3']],
    ['ParamInFragmentArgument', [], ['1', '2', '3']],
    ['ConditionalDefault', [2], ['todo 1', 'todo 2', 'todo 3']],
    ['StructuredSpread', [], ['todo 1', 'todo 2', 'todo 3']],
    ['ParamInPageFragment', [], ['avatar-5', 'avatar-7']],
  ] as const)('review: %s(%j)', async (fn, args, expected) => {
    expect((await run(`pages-review-${fn}.ts`, fn, ...args)).value).toEqual(expected);
  });
  it("binds the second function's page parameter, and values computed from it, to page variables", async () => {
    const [document] = Object.values(documents('pages-review-ParamInFragmentArgument.ts'));
    expect(document).toContain('author @include(if: $include)');
    expect(document).toContain('avatar(size: $size)');
    const { value, sent } = await run('pages-review-ParamInFragmentArgument.ts', 'ParamInFragmentArgument');
    expect(value).toEqual(['1', '2', '3']);
    expect(sent.map(({ variables }) => variables)).toEqual([
      { offset: 0, include: true, size: 5 },
      { offset: 2, include: false, size: 0 },
    ]);
  });

  it('keeps a value of the component named like the page parameter apart from it', async () => {
    for (const name of ['ShadowedGuard', 'DestructuredShadowedGuard']) {
      const [document] = Object.values(documents(`pages-review-${name}.ts`));
      expect([name, document]).toEqual([name, expect.stringContaining('text @include(if: $include)')]);
      const { sent } = await run(`pages-review-${name}.ts`, name, 1);
      expect(sent.map(({ variables }) => variables)).toEqual([
        { offset: 0, include: true, include_2: false },
        { offset: 2, include: true, include_2: false },
      ]);
    }
  });

  it.each([
    [
      'pagesArrayMethods.ts',
      {
        Slice: ['todo 3'],
        Filter: ['todo 1', 'todo 2'],
        At: ['todo 3'],
        ToReversed: ['todo 3', 'todo 1', 'todo 2'],
        Concat: ['todo 1', 'todo 2', 'todo 3', 'todo 1', 'todo 2', 'todo 3'],
        SpreadArray: ['todo 1', 'todo 2', 'todo 3'],
        ForOf: ['todo 1', 'todo 2', 'todo 3'],
        ReduceSpread: ['todo 1', 'todo 2', 'todo 3'],
        ReduceConcat: ['todo 1', 'todo 2', 'todo 3'],
        Find: 'todo 3',
        Entries: ['todo 1', 'todo 3'],
      },
    ],
    [
      'pagesArrayMethodsStructured.ts',
      {
        Slice: ['todo 1', 'todo 2', 'todo 3'],
        Filter: ['todo 1', 'todo 2', 'todo 3'],
        At: ['todo 1', 'todo 2'],
        ToReversed: ['todo 3', 'todo 1', 'todo 2'],
        Concat: ['todo 1', 'todo 2', 'todo 3', 'todo 1', 'todo 2', 'todo 3'],
        SpreadArray: ['todo 1', 'todo 2', 'todo 3'],
        ForOf: ['todo 1', 'todo 2', 'todo 3'],
        Find: 'todo 1',
      },
    ],
  ] as const)('follows feed.pages through array methods that keep its pages (%s)', async (name, expected) => {
    // With the development guard on, a field the reads need and the document lacks throws.
    expect(compile(name).diagnostics).toEqual([]);
    const values: Record<string, unknown> = {};
    for (const fn of Object.keys(expected)) values[fn] = (await run(name, fn)).value;
    expect(values).toEqual(expected);
  });

  it.each(['StructuredReduce'])('diagnoses untraced fields in %s', (name) => {
    expect(compile(`pages-review-${name}.ts`).diagnostics.map(({ code }) => code)).toEqual(['TACTIQL1001']);
  });

  it('follows the pages of a feed taken apart with an array pattern ({ pages: [, ...rest] })', async () => {
    // Was TACTIQL1001: an array pattern kept only data, not the pages it takes apart.
    expect((await run('pages-review-StructuredRest.ts', 'StructuredRest')).value).toEqual(['todo 3']);
  });
}
