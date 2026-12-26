/** What an ad-hoc query (api.query()) copies of the code around it. Run by `soundness.test.ts`. */
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { executeSync, parse } from 'graphql';
import { expect, it } from 'vitest';
import { guardData, verifyArguments } from '../../../runtime/src/guard.ts';
import { file, rootValue, schema } from './projects.ts';
import { type Artifact, type Suite } from './suite.ts';

export function captures(suite: Suite): void {
  const { adhoc, compile, errors, failures, run } = suite;

  it.each(
    readFileSync(file('adhocCaptures.ts'), 'utf8')
      .split('\n')
      .flatMap((line) => /^export function (\w+)/.exec(line)?.[1] ?? []),
  )('reads what an ad-hoc query captures as of its own call when two are in flight: %s', async (name) => {
    const { code, diagnostics } = compile('adhocCaptures.ts', true);
    expect(diagnostics).toEqual([]);
    const verifyName = /import \{ verifyArguments as ([\w$]+) \} from "[^"]*";/.exec(code!)?.[1] ?? '$tactiqlVerify';
    const source = stripTypeScriptTypes(
      code!.replace(/import\s*\{[^}]*\}\s*from\s*['"][^'"]+['"];?/g, '').replace(/\bexport\s+(?=function)/g, ''),
    );
    const sent: Record<string, unknown>[] = [];
    // Both calls start before either answers, as overlapping calls of a real client do.
    const connect = () => ({
      async query(
        artifact: Artifact,
        variables: () => [Record<string, unknown>, unknown],
        read: (data: unknown, captured: unknown) => unknown,
      ) {
        const [variableValues, captured] = variables();
        sent.push(variableValues);
        await Promise.resolve();
        const result = executeSync({
          schema,
          document: parse(artifact.document),
          rootValue: rootValue(),
          variableValues,
        });
        expect(result.errors).toBeUndefined();
        return read(guardData(JSON.parse(JSON.stringify(result.data)), artifact, variableValues), captured);
      },
    });
    const settings = { limit: 1, nested: { limit: 1 }, 'max-limit': 1 };
    const calls = new Function('connect', verifyName, `${source}\nreturn ${name};`)(connect, verifyArguments)(
      undefined,
      settings,
    );
    expect(await Promise.all(calls)).toEqual([
      { count: 1, requested: 1 },
      { count: 2, requested: 2 },
    ]);
    // Each call sent its own values: the first 1, the second 2.
    expect(sent.map((variables) => Object.values(variables))).toEqual([[1], [2]]);
  });

  it('copies what a guard or an argument in an ad-hoc query reads of an object around it at the call: in, computed keys, optional chains', async () => {
    const { code, diagnostics } = compile('adhocGuards.ts', true);
    expect(failures(diagnostics)).toEqual([]);
    const verifyName = /import \{ verifyArguments as ([\w$]+) \} from "[^"]*";/.exec(code!)?.[1] ?? '$tactiqlVerify';
    const source = stripTypeScriptTypes(
      code!.replace(/import\s*\{[^}]*\}\s*from\s*['"][^'"]+['"];?/g, '').replace(/\bexport\s+(?=function)/g, ''),
    );
    const sent: Record<string, unknown>[] = [];
    // The response comes in after the function changed the object.
    const connect = () => ({
      async query(
        artifact: Artifact,
        variables: () => [Record<string, unknown>, unknown],
        read: (data: unknown, captured: unknown) => unknown,
      ) {
        const [variableValues, captured] = variables();
        sent.push(variableValues);
        await Promise.resolve();
        const result = executeSync({
          schema,
          document: parse(artifact.document),
          rootValue: rootValue(),
          variableValues,
        });
        expect(result.errors).toBeUndefined();
        return read(guardData(JSON.parse(JSON.stringify(result.data)), artifact, variableValues), captured);
      },
    });
    const call = (name: string) =>
      new Function('connect', verifyName, `${source}\nreturn ${name};`)(connect, verifyArguments)(undefined);
    for (const name of ['inTest', 'constKey', 'parameterKey', 'keyIn', 'inNested', 'optionalChain', 'testedInner']) {
      expect([name, await call(name)]).toEqual([name, ['1']]);
    }
    // Used whole: the guard reads the object when the response is in, and the field is there.
    expect(await call('usedWhole')).toEqual([['todo 1', 3]]);
    expect(await call('passedWhole')).toEqual([['todo 1', 3]]);
    expect(await call('handedOnByLet')).toEqual(['todo 1']);
    expect(await call('handedOnInPlace')).toEqual(['todo 1']);
    expect(await call('assignsAround')).toEqual([3, 3, 3, 3, 3]);
    const documents = Object.fromEntries(
      compile('adhocGuards.ts').operations.map((operation) => [operation.name, operation.document]),
    );
    expect(documents.adhocGuards_usedWhole_promiseQuery).not.toContain('@include');
    expect(documents.adhocGuards_inTest_promiseQuery).toContain('@include');
    // The argument as of the call, and the development check agrees.
    expect(await call('inArgument')).toEqual(['1']);
    expect(sent.at(-1)).toEqual({ limit: 1 });
    // An argument that reads an object the callback uses whole says what to write, and that compiles.
    expect(errors('adhocGuardErrors.ts')).toEqual(['7:52 TACTIQL1004']);
    expect(compile('adhocGuardErrors.ts').diagnostics[0]!.message).toContain(
      'also uses whole ("Object.keys(settings)")',
    );
    expect(compile('adhocGuardErrors.ts').diagnostics[0]!.message).toContain('(const limit = settings.limit;)');
    // `this` that is not the object the call is made in, or used whole: the message names it and what to write, which compiles.
    expect(errors('adhocThis.ts')).toEqual(['11:35 TACTIQL1004', '23:64 TACTIQL1004', '39:66 TACTIQL1004']);
    const [rebound, loose, whole] = compile('adhocThis.ts').diagnostics.map((diagnostic) => diagnostic.message);
    expect(rebound).toContain(
      'it reads the "this" of the function given to api.query(), which is what api.query() calls it with',
    );
    expect(rebound).toContain('Write it as an arrow function, (query) => ...');
    expect(loose).toContain('here it is what the caller of the function around it makes it');
    expect(loose).toContain('const { limit } = this; and pass limit.');
    expect(whole).toContain('also uses whole ("this.describe()")');
    expect(whole).toContain('(const limit = this.limit;)');
  });

  it('copies what an ad-hoc query reads of "this" at the call, where it is the instance or the object literal the call is made in', async () => {
    const { call, sent, code } = adhoc('adhocThisFine.ts');
    expect(code).toContain('$tactiqlThis: this == null ? this : { limit: this.limit, wide: this.wide }');
    // One todo, as the limit was at the call, and its text, as the guard was.
    for (const name of ['load', 'run', 'pending', 'literal']) {
      expect([name, await call(name)]).toEqual([name, ['todo 1']]);
      expect(sent.at(-1)!.limit).toBe(1);
    }
  });

  it('copies the private names of "this" an ad-hoc query reads at the call, under keys the read reads', async () => {
    const { call, sent, code } = adhoc('adhocPrivate.ts');
    expect(code).toContain('$tactiqlThis: this == null ? this : { ["#offset"]: this.#offset }');
    expect(code).toContain('offset: $tactiqlThis["#offset"]');
    expect(code).toContain('"#offset" in $tactiqlThis');
    expect(await call('argument')).toEqual(['todo 2', 'todo 3']);
    expect(sent.at(-1)).toEqual({ offset: 1 });
    expect(await call('body')).toEqual(['todo 1', 'todo 3']);
    expect(await call('both')).toEqual([['todo 1', 1]]);
    expect(await call('accessor')).toEqual(['todo 1', 'todo 2']);
    expect(await call('brand')).toEqual([['todo 1', true]]);
    expect(await call('method')).toEqual([['todo 1', 'limit 1']]);
    // What the message below says to write: `this` is the live object in the read, the argument a const.
    expect(await call('advised')).toEqual([['todo 1', 'limit 2']]);
    expect(await call('load')).toEqual([['todo 1', 1]]);
    // A private method called in the read: `this` is used whole there, so an argument read of it is not copied.
    expect(errors('adhocPrivateErrors.ts')).toEqual(['11:59 TACTIQL1004']);
    expect(compile('adhocPrivateErrors.ts').diagnostics[0]!.message).toContain('also uses whole ("this.#describe()")');
    expect(compile('adhocPrivateErrors.ts').diagnostics[0]!.message).toContain('(const limit = this.#limit;)');
  });

  it('names the kind of query a message is about (api.query(), startPages(), startQuery(), a definition), and what it says to write compiles', async () => {
    const diagnostics = compile('queryKindErrors.ts').diagnostics;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '13:52 TACTIQL1004',
      '16:32 TACTIQL1101',
      '21:33 TACTIQL1004',
      '25:43 TACTIQL1003',
      '28:88 TACTIQL1003',
      '33:10 TACTIQL1101',
      '35:70 TACTIQL1003',
      '36:64 TACTIQL1101',
    ]);
    const [call, guard, throws, args, feed, start, defined, definedGuard] = diagnostics.map(
      (diagnostic) => diagnostic.message,
    );
    expect(call).toContain('must be known when api.query() is called');
    expect(call).toContain('Compute the value before api.query() (const limit = next();)');
    expect(guard).toContain('Assign it to a const before api.query() (const ok = check();)');
    expect(throws).toContain('before api.query()');
    expect(args).toContain(
      'Keep the result in a const before api.query() (const args = make(n);) and pass it: query.todos(args)',
    );
    expect(feed).toContain('Keep the result in a const before startPages() (const args = first(n);)');
    expect(start).toContain('Assign it to a const before startQuery() (const ok = check();)');
    expect(defined).toContain("Take them as the definition's argument, (query, args) => query.todos(args)");
    expect(defined).toContain('startQuery(defined, make(n))');
    expect(definedGuard).toContain('(query, { ok }) => (ok ? ... : ...)');
    expect(diagnostics.map((diagnostic) => diagnostic.message).join('\n')).not.toMatch(
      /page is requested|startPages\(\)[^]*api\.query|before startQuery\(\)[^]*api\.query/,
    );
    expect(compile('queryKindAdvised.ts').diagnostics).toEqual([]);
    const { call: run, sent } = adhoc('queryKindAdvised.ts');
    expect(await run('call')).toEqual(['todo 1']);
    expect(await run('guard')).toEqual(['todo 1']);
    expect(await run('argsCall', 2)).toEqual(['todo 1', 'todo 2']);
    expect(sent.at(-1)).toEqual({ limit: 2 });
  });

  it('copies an arguments object an ad-hoc query reads whole, spreads or picks one of at the call', async () => {
    const { call } = adhoc('argumentFormsAdhoc.ts');
    expect(await call('spread')).toEqual(['1']);
    expect(await call('either', true)).toEqual(['2', '3']);
    expect(await call('either', false)).toEqual(['1']);
    expect(await call('whole')).toEqual(['1']);
    // A nested input object changed in flight: sent as of the call, and read as sent.
    const { call: nested, sent } = adhoc('argumentFormsAdhoc.ts');
    expect(await nested('nested')).toEqual(['1', '2']);
    expect(sent).toEqual([{ limit: 2, filter: { done: true, authorIds: ['u1'] } }]);
    // A recursive input type, nested 11 deep and changed at its deepest while in flight: sent and read as of the call.
    const { call: recursive, sent: sentRecursive } = adhoc('argumentFormsAdhoc.ts');
    expect(await recursive('recursive')).toEqual(['1', '2', '3']);
    let filter: Record<string, unknown> = { done: true };
    for (let depth = 0; depth < 10; depth++) filter = { and: [filter] };
    expect(JSON.parse(JSON.stringify(sentRecursive))).toEqual([{ limit: 3, filter }]);
  });

  it('runs each form of the actions, captures and grouping rounds with a feature of the rounds merged since', async () => {
    const value = async (fn: string, ...args: unknown[]) => (await run('sweep.ts', fn, ...args)).value;
    const flip = (p: { on: boolean }) => () => void (p.on = true);
    // A registry's callbacks read the grouped todos.
    const rows = [
      ['todo 1', 'user 1'],
      ['todo 3', 'user 3'],
      ['todo 2', 'user 2'],
    ];
    expect(await value('RegistryGroup')).toEqual(rows);
    expect(await value('RegistryTakenOut', 'text')).toEqual(['todo 1', 'todo 2', 'todo 3']);
    expect(await value('RegistryTakenOut', 'done')).toEqual([false, true, false]);
    expect(await value('RegistryRecord')).toEqual(rows);
    // A hidden call turns the guard on between the start and the read: the field is there.
    const off = () => ({ on: false });
    let p = off();
    expect(await value('HiddenGroup', p, flip(p))).toEqual(['user 1', 'user 2', 'user 3']);
    p = off();
    expect(await value('HiddenArguments', p, { limit: 2 }, flip(p))).toEqual(['todo 1', 'todo 2']);
    p = off();
    const action = await run('sweep.ts', 'HiddenAction', p, flip(p));
    expect([action.value, action.sent.at(-1)!.variables]).toEqual([true, { id: '2' }]);
    // A fragment argument computed from a prop, and a value every query computes, on the grouped todos.
    expect(await value('PropArgumentGroup', { size: 5 })).toEqual(['avatar-10', 'avatar-10', 'avatar-10']);
    expect(await value('PropArgumentRecord', { size: 5 })).toEqual([['avatar-12'], ['avatar-12'], ['avatar-12']]);
    expect(await value('AmbientGroup')).toEqual(['avatar-80', 'avatar-80', 'avatar-80']);
    expect(await value('AmbientTakenOut')).toEqual(['avatar-80', 'avatar-80', 'avatar-80']);
    // An action next to a nested feed, run with a node of a later page.
    const feed = await run('sweep.ts', 'FeedAction');
    expect([feed.value, feed.sent.at(-1)!.variables]).toEqual([true, { id: 'todo 03' }]);
    const tuple = await run('sweep.ts', 'FeedActionTuple');
    expect([tuple.value, tuple.sent.at(-1)!.variables]).toEqual([true, { id: 'user 1' }]);
    // A feed in a list or tuple.
    expect((await run('sweepTuple.ts', 'Only')).value).toBe('todo 01');
    expect((await run('sweepTuple.ts', 'Indexed')).value).toBe('todo 01');
    expect((await run('sweepTuple.ts', 'Local')).value).toBe('todo 03');
    const later = await run('sweepTuple.ts', 'TupleFeedAction');
    expect([later.value, later.sent.at(-1)!.variables]).toEqual([true, { id: 'user 3' }]);
    // api.query() captures, changed while the request is in flight.
    const { call } = adhoc('sweepAdhoc.ts');
    expect(await call('registry')).toEqual([['todo 1', 'user 1']]);
    expect(await call('ambient')).toEqual(['avatar-80']);
    expect(await call('hidden', () => {})).toEqual(['1']);
    expect(await call('board')).toEqual(['1']);
    // What does not compile says what to write, and that is sweepAdhoc.ts's Board.
    expect(errors('sweepErrors.ts')).toEqual(['12:67 TACTIQL1003']);
    expect(compile('sweepErrors.ts').diagnostics[0]!.message).toContain(
      'Write them out: query.todos({ limit: this.limit, offset: 0 } as { limit: number; offset: number })',
    );
  });
}
