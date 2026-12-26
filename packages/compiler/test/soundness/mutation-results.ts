/** What is read of a mutation's result, awaited, in .then, unwrapped or handed on; subscriptions sharing a stream. Run by `soundness.test.ts`. */
import { expect, it } from 'vitest';
import type { Suite } from './suite.ts';

export function mutationResults(suite: Suite): void {
  const { compile, documents, errors, run, runProgram } = suite;

  it('selects what the caller reads of a member of the mutation result an action returns (AN audit)', async () => {
    // AN's program, `mutation.addTodo(...).author` returned by the action, reads author off the promise: undefined whatever is
    // selected, refused as TACTIQL1350 (below). Written with await or .then, each way the member leaves
    // the action is followed: the caller's reads are selected under it.
    const docs = Object.fromEntries(
      Object.entries(documents('actionMembers.ts')).map(([name, text]) => [
        name.replace(/^actionMembers_/, ''),
        text.replace(/\s+/g, ' '),
      ]),
    );
    const author = /addTodo\(text: \$text\) \{ __typename author \{ __typename name \} \}/;
    for (const name of ['Then_addTodoMutation', 'Destructured_addTodoMutation', 'InObject_addTodoMutation'])
      expect([name, docs[name]]).toEqual([name, expect.stringMatching(author)]);
    expect(docs.useAddDone_addTodoMutation).toContain(
      'addTodo(done: true, text: $text) { __typename author { __typename name } }',
    );
    expect(docs.useAdd_addTodoMutation).toContain('addTodo(text: $text) { __typename text }');
    expect(docs.ListItem_addTodosMutation).toContain('addTodos(texts: $texts) { __typename text }');
    expect(docs.Optional_updateTodoMutation).toContain('{ __typename author { __typename name } }');
    expect(docs.Deeper_addTodoMutation).toContain(
      'author { __typename todoPages_cfae54d3: todoPages(first: 1) { __typename edges { __typename } } }',
    );
    const runs: unknown[] = [];
    for (const [fn, ...args] of [
      ['Member'],
      ['Narrowed', true],
      ['Narrowed', false],
      ['Then'],
      ['Destructured'],
      ['InObject'],
      ['Deeper'],
    ] as [string, ...unknown[]][]) {
      runs.push([fn, ...args, (await run('actionMembers.ts', fn, ...args)).value]);
    }
    expect(runs).toEqual([
      ['Member', 'user 9'],
      ['Narrowed', true, 'x'],
      ['Narrowed', false, 'user 9'],
      ['Then', 'user 9'],
      ['Destructured', 'user 9'],
      ['InObject', ['user 9', 'o']],
      ['Deeper', 1],
    ]);
  });

  it("refuses a member read off a mutation call's promise, naming it (TACTIQL1350, AN's audit)", () => {
    const result = compile('actionMembersRefused.ts');
    const found = result.diagnostics.map(
      (diagnostic) =>
        `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.message.match(/^"([^"]+)"/)?.[1]}`,
    );
    expect(found).toEqual([
      '7:38 TACTIQL1350 author',
      '18:50 TACTIQL1350 0',
      '19:48 TACTIQL1350 author',
      '21:13 TACTIQL1350 author',
      '21:21 TACTIQL1350 text',
      '24:55 TACTIQL1350 author',
      '29:10 TACTIQL1350 done',
    ]);
    expect(result.diagnostics[0]!.message).toBe(
      '"author" is read off the promise mutation.addTodo(...) returns (a mutation\'s call is sent and resolves later), not off its result: ' +
        'it is undefined, whatever the mutation selects. Await it first, (await mutation.addTodo(...)).author, or take it in .then((result) => result.author).',
    );
    expect(result.diagnostics.every((diagnostic) => diagnostic.recipe === 'await-first')).toBe(true);
  });

  it("follows a mutation's promise where it goes: a const, a helper returning it, ?:, Promise.all; a let set again is said (QA12 #4)", () => {
    // Was (main at 723c9554): only a member read on the call itself was TACTIQL1350; through `const pending`, `send()`, a
    // conditional or an unawaited Promise.all the read was undefined at run time, and the mutation selected nothing under it, silently.
    const result = compile('mutationPromiseHeld.ts');
    expect(
      result.diagnostics.map(
        (diagnostic) =>
          `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.severity} ${diagnostic.message
            .match(/^"([^"]+)" is read off (\S+)/)
            ?.slice(1)
            .join(' ')}`,
      ),
    ).toEqual([
      '8:10 TACTIQL1350 error author "pending",',
      '15:10 TACTIQL1350 error author "send()",',
      '21:10 TACTIQL1350 error author the',
      '27:10 TACTIQL1350 error 0 "Promise.all([mutation.addTodo({',
      '35:10 TACTIQL1350 warning author "pending",',
    ]);
    expect(result.diagnostics[0]!.message).toContain(
      'Await it first, (await pending).author, or take it in .then((result) => result.author).',
    );
    expect(result.diagnostics[3]!.message).toContain('a promise of what mutation.addTodo(...) resolves to');
    expect(result.diagnostics[3]!.message).toContain('(await Promise.all([mutation.addTodo({ text })]))[0]');
    expect(result.diagnostics[4]!.message).toContain('the compiler cannot tell which here');
  });

  it("selects what is read of a mutation's result awaited, in .then or ['then'], through Promise.all or use() (QA12 #4, #5)", async () => {
    // Was (main at 723c9554): `mutation.addTodo(...)['then'](...)` was TACTIQL1350, "'then'" read off the promise.
    const result = compile('mutationPromiseUnwrapped.ts');
    expect(result.diagnostics).toEqual([]);
    for (const operation of result.operations.filter((each) => !each.name.endsWith('_Void_addTodoMutation'))) {
      expect([operation.name, operation.document.replace(/\s+/g, ' ')]).toEqual([
        operation.name,
        expect.stringContaining('addTodo(text: $text) { __typename author { __typename name } }'),
      ]);
    }
    const runs: unknown[] = [];
    for (const fn of ['NamedThen', 'BracketThen', 'All', 'SeparateAwait', 'ReturnedAwaited'])
      runs.push([fn, (await run('mutationPromiseUnwrapped.ts', fn, 'x')).value]);
    expect(runs).toEqual(
      ['NamedThen', 'BracketThen', 'All', 'SeparateAwait', 'ReturnedAwaited'].map((fn) => [fn, 'user 9']),
    );
  });

  it("follows a mutation's promise through Promise.resolve, an array, a function called on the spot, .finally; a ref or state by its type (QA13 #11)", () => {
    // Was (main at 72b29a08): none of these was TACTIQL1350; each read is undefined at run time, and the mutation selected nothing under it.
    expect(errors('mutationPromiseFollowed.ts')).toEqual(
      ['7:10', '14:10', '21:10', '27:10', '33:10', '41:10', '48:10'].map((at) => `${at} TACTIQL1350`),
    );
    const messages = compile('mutationPromiseFollowed.ts').diagnostics.map((diagnostic) => diagnostic.message);
    expect(messages[0]).toContain(
      '"author" is read off "Promise.resolve(mutation.addTodo({ text }))", a promise of what mutation.addTodo(...) resolves to',
    );
    expect(messages[2]).toContain('Await it first, (await list[0]).author');
    expect(messages[5]).toBe(
      '"author" is read off "ref.current", which holds a promise (Promise<Todo>), as a mutation\'s call returns, not its result: ' +
        'it is undefined, whatever the mutation selects. Await it first, (await ref.current).author, or take it in .then((result) => result.author).',
    );
  });

  it("selects what is read of a mutation's result unwrapped where it goes; members every promise has and a Promise of the project's are no TACTIQL1350 (QA13 #11, #12, #17)", async () => {
    // Was (main at 72b29a08): ComputedThen (`[key]`, `key = 'then'`), PromiseToString and ShadowedPromise were TACTIQL1350.
    const result = compile('mutationPromiseFollowedFine.ts');
    expect(result.diagnostics).toEqual([]);
    const author = (name: string) =>
      result.operations
        .find((operation) => operation.name === `mutationPromiseFollowedFine_${name}_addTodoMutation`)
        ?.document.replace(/\s+/g, ' ');
    for (const name of ['Resolved', 'AsyncWrapped', 'Destructured', 'ThenByName', 'ForAwait', 'ComputedThen']) {
      expect([name, author(name)]).toEqual([name, expect.stringContaining('author { __typename name } }')]);
    }
    const runs: unknown[] = [];
    for (const fn of [
      'Resolved',
      'AsyncWrapped',
      'Destructured',
      'ThenByName',
      'ForAwait',
      'ComputedThen',
      'PromiseToString',
      'PromiseTag',
      'ShadowedPromise',
    ]) {
      runs.push([fn, (await run('mutationPromiseFollowedFine.ts', fn, 'x')).value]);
    }
    expect(runs).toEqual([
      ...['Resolved', 'AsyncWrapped', 'Destructured', 'ThenByName', 'ForAwait', 'ComputedThen'].map((fn) => [
        fn,
        'user 9',
      ]),
      ['PromiseToString', '[object Promise]'],
      ['PromiseTag', 'Promise'],
      ['ShadowedPromise', 'local author'],
    ]);
    // One imported from a module of the project is not the global either; the global with members a project file adds
    // to it is still the library's.
    expect(compile('mutationPromiseImported.ts').diagnostics).toEqual([]);
    expect(errors('mutationPromiseAugmented.ts')).toEqual(['7:10 TACTIQL1350']);
  });

  it("refuses what an iterator hands out, a Set's items, a generator's, an iterable class's, a parameter typed after a function (QA9)", () => {
    // Was (main at 65e8e9c7): ShowsNext, Generated, Iterable and ParameterTyped selected text only, silently (the method or the
    // first function the type was made from: qaMakeText for `make: typeof qaMakeText`); SetEach TACTIQL1055.
    // Generated (36:35) was refused until the matrix's components (item 3 of the round after QA10): a generator's items are
    // what it yields, followed now, both functions' reads in its query.
    expect(errors('qa9Refused.ts')).toEqual([
      '28:10 TACTIQL1055',
      '32:30 TACTIQL1055',
      '40:36 TACTIQL1055',
      '46:10 TACTIQL1055',
    ]);
    const generated =
      compile('qa9Refused.ts').operations.find((operation) => operation.name === 'qa9Refused_GeneratedQuery')
        ?.document ?? '';
    expect([/\btext\b/.test(generated), /\bdone\b/.test(generated)]).toEqual([true, true]);
  });

  it("selects what the caller of an action's run reads of the mutation result the action returns", async () => {
    expect((await run('actions.ts', 'ReturnsInline')).value).toBe('inline');
    expect((await run('actions.ts', 'ReturnsFromBlock')).value).toBe('user 9');
    expect((await run('actions.ts', 'ReturnsNamed')).value).toBe(false);
    expect((await run('actions.ts', 'ReturnsUnread')).value).toBe('sent');
    expect((await run('actions.ts', 'ReturnsWithData')).value).toEqual(['todo 2', false]);
    const document = (name: string) =>
      compile('actions.ts')
        .operations.find((operation) => operation.name === `soundness_actions_${name}_addTodoMutation`)!
        .document.replace(/\s+/g, ' ');
    expect(document('ReturnsUnread')).toContain('addTodo(text: $text) { __typename }');
  });

  it("merges what callers read from a hook's mutation or subscription result into its operation", async () => {
    // A returned function that performs the mutation, alone and in an object.
    expect((await run('executorHooks.ts', 'Add')).value).toBe('9');
    // The fixture server has no updateTodo: it resolves to null.
    expect((await run('executorHooks.ts', 'Actions')).value).toEqual(['y', undefined]);
    const operations = compile('executorHooks.ts').operations;
    const fragments = (name: string) =>
      operations
        .find((operation) => operation.name === `executorHooks_${name}`)!
        .fragments.map((fragment) => fragment.name);
    // A returned event and a reducer's value; callers in another module too.
    expect(fragments('useLatest_todoAddedSubscription')).toEqual([
      'executorCallers_Elsewhere_useLatest',
      'executorHooks_Latest_useLatest',
    ]);
    expect(fragments('useAll_todoAddedSubscription')).toEqual(['executorHooks_All_useAll']);
    expect(fragments('useAddTodo_addTodoMutation')).toEqual([
      'executorCallers_Elsewhere_useAddTodo_result',
      'executorHooks_Add_useAddTodo_result',
    ]);
    const document = (name: string) =>
      operations.find((operation) => operation.name === `executorHooks_${name}`)!.document.replace(/\s+/g, ' ');
    expect(document('useLatest_todoAddedSubscription')).toContain(
      'todoAdded(authorId: $authorId) { __typename author { __typename name } text }',
    );
    expect(document('useAll_todoAddedSubscription')).toContain('todoAdded(authorId: $authorId) { __typename done }');
    expect(document('update_updateTodoMutation')).toContain('updateTodo(input: {id: $id}) { __typename done text }');
    expect(compile('../hooks/executorCallers.ts').diagnostics).toEqual([]);
  });

  it('sends calls of one subscription field with the same arguments in one function as one operation, and keeps the others apart', async () => {
    const docs = documents('sharedSubscriptions.tsx');
    const names = Object.keys(docs).map((name) => name.replace(/^sharedSubscriptions_/, ''));
    // One each for the calls that share; the others keep their own, and their numbers.
    expect(names).toEqual([
      'SharedLatest_todoAddedSubscription',
      'useSharedTicks_tickSubscription',
      'ApartValues_todoAddedSubscription',
      'ApartValues_todoAddedSubscription2',
      'ApartValues_todoAddedSubscription3',
      'ApartShadowed_todoAddedSubscription',
      'ApartShadowed_todoAddedSubscription2',
      'ApartLater_todoAddedSubscription',
      'ApartLater_todoAddedSubscription2',
      'ApartHanded_todoAddedSubscription',
      'ApartHanded_todoAddedSubscription2',
      'ApartContext_todoAddedSubscription',
      'ApartContext_todoAddedSubscription2',
      'useApartOne_todoAddedSubscription',
      'useApartTwo_todoAddedSubscription',
    ]);
    // What each of the three calls reads.
    expect(docs.sharedSubscriptions_SharedLatest_todoAddedSubscription!.replace(/\s+/g, ' ')).toContain(
      'todoAdded(authorId: $authorId) { __typename author { __typename name } done text }',
    );
    const runs: unknown[] = [];
    for (const [fn, ...args] of [
      ['SharedLatest', 'u1'],
      ['SharedLatest', ''],
      ['SharedTicks'],
      ['ApartValues', 'a', 'b'],
      ['ApartShadowed', 'u1'],
      ['ApartLater', 'u1', 2],
      ['ApartHanded', { base: 4 }],
      ['ApartContext', 'u1'],
      ['ApartFunctions', 'u1'],
    ] as [string, ...unknown[]][]) {
      const { value, sent } = await runProgram('sharedSubscriptions.tsx', 'sharedSubscriptions.tsx', fn, ...args);
      runs.push([fn, ...args, value, new Set(sent.map((each) => each.operation)).size]);
    }
    // The value of each call, and how many operations the function sent.
    expect(runs).toEqual([
      ['SharedLatest', 'u1', ['user 7', ['todo 7'], false], 1],
      ['SharedLatest', '', ['user 7', ['todo 7'], undefined], 1],
      ['SharedTicks', [1, 1], 1],
      ['ApartValues', 'a', 'b', ['todo 7', false, '7'], 3],
      ['ApartShadowed', 'u1', ['todo 7', false], 2],
      ['ApartLater', 'u1', 2, ['todo 7', 3], 2],
      ['ApartHanded', { base: 4 }, 'todo 7avatar-8', 2],
      ['ApartContext', 'u1', ['todo 7', false], 2],
      ['ApartFunctions', 'u1', ['todo 7', false], 2],
    ]);
  });
}
