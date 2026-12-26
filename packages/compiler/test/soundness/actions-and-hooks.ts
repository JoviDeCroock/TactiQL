/** Actions, hooks and contexts: what their callers and readers read. Run by `soundness.test.ts`. */
import { executeSync, parse } from 'graphql';
import { expect, it } from 'vitest';
import { guardData } from '../../../runtime/src/guard.ts';
import { rootValue, schema } from './projects.ts';
import { provide } from './stand-ins.ts';
import type { Suite } from './suite.ts';

export function actionsAndHooks(suite: Suite): void {
  const { compile, documents, failures, run } = suite;

  it("follows a feed, a hook's own query and a context of either of two hooks (QA9, followed on main too)", () => {
    const docs = documents('qa9Proof.tsx');
    for (const name of [
      'qa9Proof_useQaOpenPagesQuery',
      'qa9Proof_useQaDonePagesQuery',
      'qa9Proof_useQaFirstQuery',
      'qa9Proof_useQaSecondQuery',
    ]) {
      expect([name, /\btext\b/.test(docs[name] ?? '')]).toEqual([name, true]);
    }
    for (const name of ['qa9Proof_EitherContextQuery', 'qa9Proof_EitherContextQuery2'])
      expect([name, /\bdone\b/.test(docs[name] ?? '')]).toEqual([name, true]);
  });

  it("sends a value every query computes that a function receiving data passes on as a child's argument, and checks it at the read", async () => {
    provide(undefined);
    const constant = await run('passedAmbient.ts', 'Const');
    expect(constant.value).toEqual(['avatar-40', 'avatar-40']);
    expect(constant.sent).toEqual([{ operation: 'passedAmbient_ConstQuery', variables: { avatar: 40 } }]);
    const context = await run('passedAmbient.ts', 'Context');
    expect(context.value).toEqual(['avatar-25', 'avatar-25']);
    expect(context.sent).toEqual([{ operation: 'passedAmbient_ContextQuery', variables: { size: 25 } }]);
    try {
      await expect(run('passedAmbient.ts', 'Provided', provide)).rejects.toThrow(
        'with $size = 25 for it, read from Theme where the query starts: a provider of Theme between that component and this one gives this read another value',
      );
    } finally {
      provide(undefined);
    }
  });

  it('fetches what every reader of a context reads in the query of its provider, and a provider out of sight is caught at the read', async () => {
    const provider = compile('contextProvider.tsx');
    expect(failures(provider.diagnostics)).toEqual([]);
    /** What a provider's query gives its readers, with the development guard on. */
    const providedBy = (operation: { name: string; id: string; document: string }) => {
      const result = executeSync({ schema, document: parse(operation.document), rootValue: rootValue() });
      expect(result.errors).toBeUndefined();
      const data = guardData(JSON.parse(JSON.stringify(result.data)), { kind: 'query', ...operation }) as {
        viewer: unknown;
      };
      return { viewer: data.viewer, signOut: () => {} };
    };
    try {
      provide(providedBy(provider.operations[0]!));
      expect((await run('contextReaders.ts', 'Name')).value).toBe('user 0');
      expect((await run('contextReaders.ts', 'Avatar')).value).toBe('avatar-40');
      expect((await run('contextReaders.ts', 'Written')).value).toEqual([]);
      // A provider the compiler cannot see, with data of a query that selected nothing for the readers: the guard catches the read.
      provide(
        providedBy({ name: 'Elsewhere', id: 'elsewhere', document: 'query Elsewhere { viewer { __typename id } }' }),
      );
      await expect(run('contextReaders.ts', 'Name')).rejects.toThrow(/name/);
    } finally {
      provide(undefined);
    }
  });

  it("follows an action's run however it is handed on: what the action reads of its argument is selected where run is called", async () => {
    // Without `done` selected the guard throws at the read; in production the mutation would be sent with id "".
    for (const form of ['Indexed', 'Later', 'InObject', 'Alone', 'Tuple', 'Whole', 'HandedOn']) {
      const { value, sent } = await run('actions.ts', form);
      expect([form, value, sent.at(-1)]).toEqual([
        form,
        true,
        { operation: expect.stringMatching(/deleteTodoMutation$/), variables: { id: '2' } },
      ]);
    }
    // Two components naming their action the same own a fragment each, named after the component.
    expect((await run('actions.ts', 'Renamed')).value).toBeNull();
    expect((await run('actions.ts', 'RenamedToo')).value).toBeNull();
    const fragments = compile('actions.ts').operations.flatMap((operation) =>
      operation.fragments.map((fragment) => fragment.name),
    );
    expect(fragments).toContain('soundness_actions_Renamed_rename_todo');
    expect(fragments).toContain('soundness_actions_RenamedToo_rename_todo');
  });

  it('reads what either of two things a hook returns holds: one of two actions, an early return, own ?? fallback, one of two parameters, its own fields under @include', async () => {
    expect(compile('hookBranches.ts').diagnostics).toEqual([]);
    const sent = async (fn: string, ...args: unknown[]) => {
      const { value, sent } = await run('hookBranches.ts', fn, ...args);
      return [value, sent.at(-1)!.variables];
    };
    // Without `done` and `text` selected on the todo the guard throws at the read.
    expect(await sent('EitherAction', false)).toEqual([true, { id: '2' }]);
    expect(await sent('EitherAction', true)).toEqual([true, { text: 'todo 2' }]);
    expect(await sent('EarlyAction', false)).toEqual([true, { id: '2' }]);
    expect(await sent('EarlyAction', true)).toEqual([true, { text: 'todo 2' }]);
    expect(await sent('FallbackAction')).toEqual([true, { id: '2' }]);
    expect((await run('hookBranches.ts', 'PickParameter', true)).value).toBe('todo 1');
    expect((await run('hookBranches.ts', 'PickParameter', false)).value).toBe('todo 2');
    expect((await run('hookBranches.ts', 'OrParameter')).value).toBe('todo 9');
    const person = await run('hookBranches.ts', 'OwnQuery', false);
    expect([person.value, person.sent[0]!.variables]).toEqual(['user 2', { mine: false, not_mine: true }]);
    expect((await run('hookBranches.ts', 'EarlyEmpty', true)).value).toEqual(['todo 1', 'todo 2']);
    expect((await run('hookBranches.ts', 'EarlyEmpty', false)).value).toEqual([]);
  });

  it('selects what an action reads where a reader of a context its provider puts run in calls it: one action, an object of several, another module', () => {
    // (A provider is JSX, which the runner does not run: each reader's query is checked to select what its action reads.)
    expect(compile('contextActionsProvider.tsx').diagnostics).toEqual([]);
    const selected = Object.entries(documents('contextActions.tsx'))
      .filter(([name]) => name.endsWith('Query'))
      .map(([name, document]) => [
        name,
        ['done', 'text'].filter((field) => new RegExp(`\\b${field}\\b`).test(document)),
      ]);
    expect(selected).toEqual([
      ['contextActions_LocalReaderQuery', ['done']],
      ['contextActions_OtherModuleQuery', ['done']],
      ['contextActions_DestructuredQuery', ['text']],
      ['contextActions_ThroughConstQuery', ['done']],
      ['contextActions_OnTheReadQuery', ['text']],
    ]);
  });

  it("selects what the readers of a context typed with some of a schema type's fields read, an object field among them", () => {
    // Was `author { name }` alone for each: the value was taken as an object of the app's, `text` a member holding no data.
    const selected = Object.entries(documents('contextPicked.tsx')).map(([name, document]) => [
      name.replace(/^contextPicked_|Query$/g, ''),
      /\btext\b/.test(document),
      /\bauthor\b/.test(document) && /\bname\b/.test(document),
    ]);
    expect(selected).toEqual(
      [
        'ProvidesPicked',
        'ProvidesOmitted',
        'ProvidesPartlyPicked',
        'ProvidesReadonlyPicked',
        'ProvidesExtended',
        'ProvidesHolder',
      ].map((name) => [name, true, true]),
    );
  });

  it('knows hooks under other names, and fetches what is read from an earlier render unconditionally', () => {
    const { diagnostics, operations } = compile('renders.ts');
    expect(failures(diagnostics)).toEqual([]);
    const document = (name: string) =>
      operations.find((operation) => operation.name === `renders_${name}Query`)!.document;
    // State given the query's data in its component: followed, and fetched whatever the condition of the read.
    expect(document('AliasedState')).toMatch(/\btext\b(?! @include)/);
    expect(document('Memoized')).toMatch(/\btext\b(?! @include)/);
    expect(document('Deferred')).toMatch(/\btext\b(?! @include)/);
    expect(document('Current')).toContain('text @include(if: $show)');
  });

  it('knows hooks through namespaces, re-exports under other names and literal keys', () => {
    const { diagnostics, operations } = compile('rendersNamespace.ts');
    expect(failures(diagnostics)).toEqual([]);
    const document = (name: string) =>
      operations.find((operation) => operation.name === `rendersNamespace_${name}Query`)!.document;
    expect(document('NamespaceState')).toMatch(/\btext\b(?! @include)/);
    expect(document('NamespaceDeferred')).toMatch(/\btext\b(?! @include)/);
    expect(document('BracketDeferred')).toMatch(/\btext\b(?! @include)/);
  });
}
