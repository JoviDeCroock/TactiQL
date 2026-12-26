/** Arguments of a call: every passed value against every kind of child argument, module values, conversions of primitives, and arguments objects. Run by `soundness.test.ts`. */
import { basename } from 'node:path';
import { parse } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Compiler } from '../../src/index.ts';
import { ARGS, cells } from '../matrix.ts';
import { file } from './projects.ts';
import { runnable, type Suite } from './suite.ts';

export function callArguments(suite: Suite): void {
  const { adhoc, compile, errors, failures, matrix, run, runCode, runLinked } = suite;

  describe('every passed value against every kind of child argument', () => {
    let inline: Compiler;
    let native: Compiler;
    beforeAll(async () => {
      inline = await Compiler.create(matrix);
      native = await Compiler.create({ ...matrix, fragmentArguments: 'native' });
    });
    afterAll(() => {
      inline?.close();
      native?.close();
    });
    const groups = new Map<string, ReturnType<typeof cells>>();
    for (const cell of cells()) {
      const group = cell.id.split(' × ')[0]!;
      groups.set(group, [...(groups.get(group) ?? []), cell]);
    }

    it.each([...groups.keys()])(
      'compiles every value passed to a %s child to a document that reads what is asked, or names what to change',
      async (group) => {
        const path = file('matrixCell.ts');
        const problems: string[] = [];
        const advice =
          /\b(Pass|pass|Use|use|Read|read|Compute|compute|Change|Move|Make|Give|give|Declare|Call|Write|Narrow|Provide|render)\b/;
        for (const cell of groups.get(group)!) {
          for (const [mode, each] of [
            ['inline', inline],
            ['native', native],
          ] as const) {
            let result;
            try {
              result = runnable(each.transform(path, cell.code, { verify: true })!);
            } catch (error) {
              problems.push(`${cell.id} (${mode}): the compiler throws ${(error as Error).message}`);
              continue;
            }
            const errors = failures(result.diagnostics);
            for (const error of errors) {
              if (error.code === 'TACTIQL2003') problems.push(`${cell.id} (${mode}): TACTIQL2003 ${error.message}`);
              else if (!advice.test(error.message))
                problems.push(`${cell.id} (${mode}): ${error.code} says nothing to change: ${error.message}`);
            }
            if (cell.error) {
              if (!errors.length)
                problems.push(`${cell.id} (${mode}): compiles, but no query can compute the value passed`);
              continue;
            }
            if (errors.length) {
              problems.push(
                `${cell.id} (${mode}): ${errors.map((error) => `${error.code} ${error.message}`).join(' | ')}`,
              );
              continue;
            }
            // Native fragment arguments are checked by parsing; the executor runs the inline documents.
            if (mode === 'native' || cell.compileOnly) {
              for (const operation of result.operations) {
                try {
                  parse(operation.document, { experimentalFragmentArguments: true });
                } catch (error) {
                  problems.push(`${cell.id} (native): the document does not parse: ${(error as Error).message}`);
                }
              }
              continue;
            }
            try {
              const { value } = await runCode(result.code!, 'Run', ...ARGS);
              if (JSON.stringify(value) !== JSON.stringify(cell.expected))
                problems.push(
                  `${cell.id}: reads ${JSON.stringify(value)}, the source ${JSON.stringify(cell.expected)}`,
                );
            } catch (error) {
              problems.push(`${cell.id}: throws when run: ${(error as Error).message}`);
            }
          }
        }
        expect(problems).toEqual([]);
      },
    );
  });

  it('reads a list a hook or helper keeps in a const from a method that takes a function, and returns', async () => {
    expect((await run('returnedConst.ts', 'Helper')).value).toEqual(['todo 1', 'todo 3']);
    expect((await run('returnedConst.ts', 'HelperFind')).value).toBe('user 2');
    expect((await run('returnedConst.ts', 'Hook')).value).toEqual([2, ['todo 1', 'todo 3']]);
    expect((await run('returnedConst.ts', 'HookMemo')).value).toEqual(['todo 3', 'todo 2', 'todo 1']);
    expect((await run('returnedConst.ts', 'FeedItems', 2)).value).toEqual(['todo 1', 'todo 2', 'todo 3']);
  });

  it('computes arguments written by several spreads of an arguments object as the object literal does, and what it says to write where it cannot compiles', async () => {
    type Args = { limit?: number | null; offset?: number | null };
    type P = { paging?: Args; more?: Args; big?: boolean };
    // The oracle: the object literal as JavaScript builds it, and what the server returns for it.
    const forms: Record<string, (p: P) => Args> = {
      TwoSpreads: (p) => ({ ...p.paging, ...p.more }),
      LiteralThenSpreads: (p) => ({ limit: 1, ...p.paging, ...p.more }),
      AndMember: (p) => ({ limit: 3, ...(p.big && { offset: 1 }) }),
      ConditionalMember: (p) => ({ limit: 3, ...(p.big ? { offset: 1 } : {}) }),
      NullishSpread: (p) => ({ limit: 2, ...(p.paging ?? {}) }),
      LaterWins: (p) => ({ ...p.paging, limit: 1, ...(p.big && { limit: 2 }) }),
    };
    const todos = ({ limit, offset }: Args) =>
      ['1', '2', '3'].slice(offset ?? 0, limit == null ? undefined : (offset ?? 0) + limit);
    const inputs: P[] = [
      {},
      { big: true },
      { big: false },
      { paging: { limit: 2 } },
      { paging: { limit: 2, offset: 1 } },
      { more: { limit: 1 } },
      { more: { offset: 2 } },
      { paging: { limit: 2 }, more: { limit: undefined } },
      { paging: { offset: 1 }, more: { offset: null } },
      { big: true, paging: { limit: null } },
    ];
    for (const [form, build] of Object.entries(forms)) {
      for (const p of inputs) {
        const args = build(p);
        const { value, sent } = await run('spreadForms.ts', form, p);
        expect([form, p, value]).toEqual([form, p, todos(args)]);
        // Each variable sent is the object's value (as urql sends them: undefined left out, `null` sent); a literal is in the document.
        const json = JSON.parse(JSON.stringify(args)) as Record<string, unknown>;
        for (const [name, sentValue] of Object.entries(sent[0]!.variables ?? {}))
          expect([form, p, name, sentValue]).toEqual([form, p, name, json[name]]);
      }
    }
    // A fragment's arguments are what its callers pass: the message shows the expression, which compiles and computes the same.
    expect(errors('spreadFormErrors.ts')).toEqual(['6:39 TACTIQL1003']);
    expect(compile('spreadFormErrors.ts').diagnostics[0]!.message).toContain(
      'Compute "first" where comments is called and pass it as a parameter, as the object computes it: first = typeof p.more === "object" && p.more !== null && "first" in p.more ? p.more.first : 1.',
    );
    expect(compile('spreadFormAdvised.ts').diagnostics).toEqual([]);
    for (const more of [undefined, {}, { first: 3 }, { first: undefined }, { first: null }]) {
      const first = { first: 1, ...more }.first;
      expect([more, (await run('spreadFormAdvised.ts', 'Fragment', { more })).value]).toEqual([
        more,
        [Array.from({ length: first ?? 2 }, (_, index) => `c${index}`)],
      ]);
    }
  });

  it('passes module values read through a namespace import, a static of a class or a default export as fragment arguments, and reads them in a fragment', async () => {
    expect(errors('moduleValueArgs.ts')).toEqual([]);
    for (const [fn, size] of [
      ['Named', 32],
      ['Namespace', 32],
      ['Fixed', 24],
      ['Static', 48],
      ['DefaultExport', 99],
    ] as const) {
      expect([fn, (await run('moduleValueArgs.ts', fn)).value]).toEqual([fn, [`avatar-${size}`]]);
    }
    // Read in the fragment: the query computes them where it starts, from the module that holds them.
    const read = await run('moduleValueArgs.ts', 'Read');
    expect(read.value).toEqual([['avatar-32', 'avatar-48', 'avatar-99']]);
    expect(read.sent[0]!.variables).toEqual({ size: 32, size_2: 48, size_3: 99 });
    // As props a child's field argument takes: computed where the query starts.
    const props = compile('moduleValueProps.tsx');
    expect(failures(props.diagnostics)).toEqual([]);
    expect(props.operations.map((operation) => operation.variables.map((variable) => variable.expr))).toEqual([
      ['(settings.AVATAR.size === undefined ? 32 : settings.AVATAR.size)'],
      ['(Config.size === undefined ? 32 : Config.size)'],
      ['(defaults.size === undefined ? 32 : defaults.size)'],
    ]);
    // A query started in the module whose default export it reads imports that module itself, the export having no name there.
    const self = compile('moduleSelf.ts', true);
    expect(failures(self.diagnostics)).toEqual([]);
    expect(self.code).toContain('import { default as $tactiql_default } from "./moduleSelf";');
    expect(self.code).toContain('{ size: $tactiql_default.size }');
  });

  it('takes an arguments object in a function given data that each query computes: a module-level const of one, a spread of it, or one of two literals chosen by a parameter', async () => {
    expect(errors('argumentObjectsHeld.ts')).toEqual([]);
    for (const [fn, size, variables] of [
      ['ConstObject', 16, {}],
      ['PlainObject', 20, { PLAIN: 20 }],
      ['ImportedObject', 32, { AVATAR: 32 }],
      ['SpreadObject', 20, { PLAIN: 20 }],
    ] as const) {
      const ran = await run('argumentObjectsHeld.ts', fn);
      expect([fn, ran.value, ran.sent[0]!.variables]).toEqual([fn, [`avatar-${size}`], variables]);
    }
    for (const [big, size] of [
      [true, 96],
      [false, 32],
    ] as const) {
      const ran = await run('argumentObjectsHeld.ts', 'EitherObject', big);
      expect([ran.value, ran.sent[0]!.variables]).toEqual([[`avatar-${size}`], { size }]);
    }
    // Each function's constant is its own answer, on one object.
    expect((await run('argumentObjectsHeld.ts', 'TwoConstants')).value).toEqual(['avatar-20 avatar-64']);
  });

  it('names the prop that carries a field argument where props are handed on whole, and what to pass by name', () => {
    const reported = compile('wholePropsErrors.tsx').diagnostics;
    expect(
      reported.map(
        (d) =>
          `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message.replace(/, so that value .* by name, /, ' ... ')}`,
      ),
    ).toEqual([
      '9:25 TACTIQL1012[pass-by-name] <WholeFace> reads a field with "look.size", from its prop "look" ... "look" among them: look={look}.',
      '15:26 TACTIQL1012[pass-by-name] <WholeSized> reads a field with its prop "size" ... "size" among them: size={size}.',
    ]);
  });

  it('says why an arguments object in a function given data is not one each query computes, and to write one call per value of a loop', () => {
    const reported = compile('argumentObjectsHeldErrors.ts').diagnostics;
    expect(reported.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`)).toEqual([
      '9:22 TACTIQL1005[take-as-prop]',
      '13:3 TACTIQL1004[compute-final-value]',
      '18:28 TACTIQL1005[compute-in-parent]',
      '21:30 TACTIQL1005[compute-in-parent]',
      '25:44 TACTIQL1005[one-call-per-value]',
      '29:58 TACTIQL1005[one-call-per-value]',
      '40:47 TACTIQL1004[one-call-per-value]',
    ]);
    const why = reported.map((d) => d.message);
    expect(why[2]).toContain('with "LARGE", a value every query computes for itself');
    expect(why[4]).toBe(
      '"size" is each item of "SIZES" in turn, and a query asks for a field once for each argument value it knows when it starts, ' +
        'not once for each pass of a loop. Write one call for each value: avatar({ size: 24 }) and avatar({ size: 48 }).',
    );
    expect(why[5]).toContain('"size" is each item of "sizes" in turn');
    expect(why[6]).toBe(why[4]);
  });

  it('computes module values read through a namespace import, a static of a class or a default export inside a definition, api.query() and a page function', async () => {
    expect(errors('moduleValuesDefined.ts')).toEqual([]);
    // defineQuery(): in its body, and as an argument's default.
    const defined = await run('moduleValuesDefined.ts', 'Defined');
    expect(defined.value).toEqual([['avatar-32'], ['avatar-48'], ['avatar-99'], ['avatar-48']]);
    expect(defined.sent.map((each) => each.variables)).toEqual([
      { size: 32 },
      { size: 48 },
      { size: 99 },
      { size: 48 },
    ]);
    const { call, sent } = adhoc('moduleValuesDefined.ts');
    expect(await call('adhoc')).toEqual([['avatar-32', 'avatar-48', 'avatar-99']]);
    expect(sent).toEqual([{ size: 32, size_2: 48, size_3: 99 }]);
    // A feed: its page's argument and what is read of its pages.
    const feed = await run('moduleValuesDefined.ts', 'Feed');
    expect(feed.value).toEqual([
      ['todo 1', 'avatar-32', 'avatar-99'],
      ['todo 2', 'avatar-32', 'avatar-99'],
    ]);
    expect(feed.sent[0]!.variables).toEqual({ first: 2, after: null, size: 32, size_2: 99 });
  });

  it("computes the language's conversions of primitives where the query starts: in an argument, a guard, a definition, a page function and a fragment argument", async () => {
    expect(errors('pureConversions.ts')).toEqual([]);
    const sent = async (fn: string, ...args: unknown[]) =>
      (await run('pureConversions.ts', fn, ...args)).sent.map((each) => each.variables);
    expect(await sent('PureNumber', '2')).toEqual([{ limit: 2 }]);
    expect(await sent('PureParsed', '2px', '1e0')).toEqual([{ limit: 2, offset: 1 }]);
    expect(await sent('PureMath', 2.7, 0)).toEqual([{ limit: 1 }]);
    expect(await sent('PureTrimmed', '  ABCDE ')).toEqual([{ text: 'abcd' }]);
    expect(await sent('PureStringOf', 3, true)).toEqual([{ text: '33true' }]);
    expect(await sent('PureOptional', undefined)).toEqual([{ length: undefined }]);
    expect(await sent('PureOptional', ' ab ')).toEqual([{ length: 2 }]);
    expect(await sent('PureThrowing', 1.25, 1, 'a b')).toEqual([{ text: '1.3a%20b' }]);
    // The guard is the `@include` variable: the field is fetched where the code reads it, and only there.
    const shown = await run('pureConversions.ts', 'PureGuard', 'yes');
    expect([shown.value, shown.sent[0]!.variables]).toEqual(['todo 1', { include: true }]);
    const hidden = await run('pureConversions.ts', 'PureGuard', '');
    expect([hidden.value, hidden.sent[0]!.variables]).toEqual([null, { include: false }]);
    const defined = await run('pureConversions.ts', 'PureDefinition', '2');
    expect([defined.value, defined.sent[0]!.variables]).toEqual([['todo 1', 'todo 2'], { limit: 2 }]);
    const feed = await run('pureConversions.ts', 'PureFeed', '2');
    expect([feed.value, feed.sent[0]!.variables]).toEqual([['todo 1', 'todo 2'], { first: 2, after: null }]);
    // A fragment argument: folded into the document for literals, computed by the caller (by `globalThis`) for values.
    const literal = await run('pureConversions.ts', 'PureFragmentLiteral');
    expect([literal.value, literal.sent[0]!.variables]).toEqual([[['avatar-16', 2]], {}]);
    const passed = await run('pureConversions.ts', 'PureFragmentPassed', '4', ' abc ');
    expect([passed.value, passed.sent[0]!.variables]).toEqual([[['avatar-8', 3]], { first: 3, size: 8 }]);
    expect(compile('pureConversions.ts').code).toContain(
      '{ first: ((label).trim()).length, size: globalThis.Math.max(globalThis.Number(size), 8) }',
    );
  });

  it("refuses a call in an argument that is not one of the language's conversions of primitives, and says why", () => {
    expect(errors('pureConversionsErrors.ts')).toEqual([
      '7:38 TACTIQL1004',
      '12:38 TACTIQL1004',
      '18:38 TACTIQL1004',
      '23:38 TACTIQL1004',
      '29:38 TACTIQL1004',
      '36:27 TACTIQL1004',
      '43:27 TACTIQL1015',
      '48:37 TACTIQL1005',
      '58:89 TACTIQL1092',
      '69:38 TACTIQL1004',
    ]);
    const messages = failures(compile('pureConversionsErrors.ts').diagnostics).map((diagnostic) => diagnostic.message);
    expect(messages[0]).toContain(
      'but it calls Number(): "box" is not a string, number or boolean by its declared type, and converting anything else may run code of its own',
    );
    expect(messages[1]).toContain(
      'but it calls Math.random(): Math.random() gives another value each time it is called.',
    );
    expect(messages[2]).toContain(
      'but it calls parseFloat(): "parseFloat" is a name this module declares, not the language\'s parseFloat().',
    );
    expect(messages[3]).toContain(
      '"text" may be an object by its declared type (string | { trim(): string; }), whose trim() is code of its own.',
    );
    expect(messages[4]).toContain(
      "but it calls params.get(). Of calls, only the language's conversions of strings, numbers and booleans are computed where the query starts",
    );
    // Not the conversion: what it converts is declared after the query starts.
    expect(messages[5]).toContain('but "late" is declared after the query starts (line 35)');
    expect(messages[9]).toContain(
      'but it calls String(): "result" is not a string, number or boolean by its declared type',
    );
    expect(messages[7]).toContain(
      'from the prop "size" of impureAvatarOf with the call size.toFixed() (it may throw on what it is given), which the query cannot compute',
    );
    // What the conversion converts is named, not the conversion.
    expect(messages[8]).toContain('and "impureOutside" is neither.');
  });

  it('says to export the class whose static a fragment reads where a query of another module cannot import it, and the exported class runs', async () => {
    const hidden = failures(compile('moduleClassHiddenQuery.ts').diagnostics);
    expect(
      hidden.map(
        (diagnostic) => `${basename(diagnostic.file)}:${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`,
      ),
    ).toEqual(['moduleClassHidden.ts:9:30 TACTIQL1135']);
    expect(hidden[0]!.message).toContain(
      'which imports "Sizes" from moduleClassHidden.ts for it, but that module does not export it. Export the class: export class Sizes { ... }',
    );
    const shown = await runLinked('moduleClassShownQuery.ts', ['moduleClassShown.ts'], 'Shown');
    expect([shown.value, shown.sent[0]!.variables]).toEqual([['avatar-40'], { avatar: 40 }]);
  });

  it('computes the members of an arguments object under the guards the call is under', async () => {
    expect((await run('argumentObjects.ts', 'Conditional', undefined)).value).toBe('none');
    expect((await run('argumentObjects.ts', 'Conditional', { limit: 2 })).value).toEqual(['1', '2']);
    expect((await run('argumentObjects.ts', 'AfterReturn', null)).value).toBe('none');
    expect((await run('argumentObjects.ts', 'AfterReturn', { id: '3' })).value).toBe('todo 3');
    expect((await run('argumentObjects.ts', 'PropOfProps', {})).value).toBeUndefined();
    expect((await run('argumentObjects.ts', 'PropOfProps', { paging: { limit: 1, offset: 1 } })).sent).toEqual([
      { operation: 'soundness_argumentObjects_PropOfPropsQuery', variables: { limit: 1, offset: 1, paging: true } },
    ]);
    const variables = compile('argumentObjects.ts').operations.find(
      (operation) => operation.name === 'soundness_argumentObjects_ConditionalQuery',
    )!.variables;
    expect(variables.map((variable) => `${variable.name} = ${variable.expr}`)).toEqual([
      'limit = paging ? paging.limit : undefined',
      'offset = paging ? paging.offset : undefined',
      'paging = !!(paging)',
    ]);
  });

  it('compiles arguments objects in every form, each member computed under the guards of the call', async () => {
    const ids = async (fn: string, ...args: unknown[]) => (await run('argumentForms.ts', fn, ...args)).value;
    expect(await ids('Spread', { limit: 1 })).toEqual(['2']);
    expect(await ids('SpreadGuarded')).toBe('none');
    expect(await ids('SpreadGuarded', { limit: 2 })).toEqual(['1', '2']);
    expect(await ids('Either', true)).toEqual(['1', '2', '3']);
    expect(await ids('Either', false)).toEqual(['1']);
    // The offset only one side holds is sent: the type of `?:` alone would not have it.
    expect(await ids('EitherConst', true)).toEqual(['2', '3']);
    expect(await ids('EitherConst', false)).toEqual(['1']);
    expect(await ids('EitherGuarded', true)).toBe('none');
    expect(await ids('EitherGuarded', true, { limit: 2 })).toEqual(['1', '2']);
    expect(await ids('EitherGuarded', false, { limit: 2 })).toEqual(['1']);
    expect(await ids('Defaulted')).toEqual(['1', '2']);
    expect(await ids('Defaulted', { limit: 1, offset: 2 })).toEqual(['3']);
    expect(await ids('DefaultedMember', {})).toEqual(['1', '2']);
    expect(await ids('Renamed', { paging: { limit: 1, offset: 1 } })).toEqual(['2']);
    expect((await run('argumentForms.ts', 'Nested', true)).sent[0]!.variables).toEqual({ done: true });
    expect((await run('argumentForms.ts', 'NestedConst', true)).sent[0]!.variables).toEqual({ filter: { done: true } });
    expect(await ids('NestedObject', { done: false })).toEqual(['1', '2']);
    expect(await ids('AsConst')).toEqual(['1', '2']);
    expect(await ids('Satisfies', 1)).toEqual(['1']);
    expect(await ids('SatisfiesConst', 2)).toEqual(['1', '2']);
    expect(await ids('Assigned', true)).toEqual(['1', '2', '3']);
    expect(await ids('Assigned', false)).toEqual(['1']);
    expect(await ids('AssignedLet', true)).toEqual(['1', '2', '3']);
    expect(await ids('AssignedLet', false)).toEqual(['1']);
    // What cannot be computed where the query starts names the part, and what the message says to write compiles.
    expect(errors('argumentFormErrors.ts')).toEqual([
      '11:23 TACTIQL1003',
      '17:23 TACTIQL1003',
      '23:24 TACTIQL1003',
      '31:18 TACTIQL1004',
    ]);
    const [call, wide, either, after] = compile('argumentFormErrors.ts').diagnostics.map(
      (diagnostic) => diagnostic.message,
    );
    expect(call).toContain('(const args = make(paging);) and pass it: q.todos({ ...args, offset: 1 })');
    expect(wide).toContain('"settings" is Settings. Write them out: q.todos({ limit: settings.limit, offset: 1 })');
    expect(either).toContain('(in "big ? make(paging) : SMALL")');
    expect(either).toContain('pass it: q.todos(big ? args : SMALL)');
    expect(after).toContain('compute the final value before startQuery()');
    const fine = async (fn: string, ...args: unknown[]) => (await run('argumentFormFine.ts', fn, ...args)).value;
    // `{ offset: 1, ...base }`: the spread's offset where it has one, else 1.
    expect(await fine('SpreadUnder', { limit: 1 })).toEqual(['2']);
    expect(await fine('SpreadUnder', { limit: 2, offset: 0 })).toEqual(['1', '2']);
    expect(await fine('SpreadUnder', { limit: 2, offset: undefined })).toEqual(['1', '2']);
    expect(await fine('SpreadOver', { limit: 1 })).toEqual(['2']);
    expect(await fine('SpreadOver', { limit: 2, offset: 0 })).toEqual(['1', '2']);
    expect(await fine('SpreadCall', { limit: 1 })).toEqual(['2', '3']);
    expect(await fine('SpreadWide', { limit: 1, theme: 'dark' })).toEqual(['2']);
    expect(await fine('EitherCall', true, { limit: 1 })).toEqual(['1', '2']);
    expect(await fine('EitherCall', false, { limit: 1 })).toEqual(['1']);
    expect(await fine('AssignedAfter', true)).toEqual(['1', '2', '3']);
  });
}
