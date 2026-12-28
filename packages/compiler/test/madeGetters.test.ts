/**
 * A function that returns query data, kept in another module and read there through a cast, where its own code does not
 * say what it returns: one that a generic function or class makes (`make(q.account)` returns a `T`), and a generator,
 * which gives its data by `yield`. The type where it is made, or of the generator, says it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL =
  'type Query { account: Account! accounts: [Account!]! }\ntype Account { id: ID! name: String! imageUrl: String! }\n';
const READ = '.imageUrl';
const CAST = '{ imageUrl: string }';

/** What the other module keeps, and how it reads it. */
const KEEPS = {
  getter: ['() => unknown', `(held!() as ${CAST})${READ}`],
  object: ['{ get(): unknown }', `(held!.get() as ${CAST})${READ}`],
  item: ['() => { item: unknown }', `(held!().item as ${CAST})${READ}`],
  promise: ['() => Promise<unknown>', `String(held!().then((one) => (one as ${CAST})${READ}))`],
  iterator: ['() => Iterator<unknown>', `(held!().next().value as ${CAST})${READ}`],
  iterable: ['() => Iterable<unknown>', `[...held!()].map((one) => (one as ${CAST})${READ}).join()`],
  loop: [
    '() => Iterable<unknown>',
    `(() => { let out = ''; for (const one of held!()) out += (one as ${CAST})${READ}; return out; })()`,
  ],
  unread: ['() => unknown', 'typeof held'],
  ignored: ['() => unknown', "(() => { held!(); return ''; })()"],
  compared: ['() => unknown', 'String(held!() === null)'],
  other: ['() => { count: number; item: unknown }', 'held!().count'],
  counted: ['() => Iterable<unknown>', '(() => { let n = 0; for (const _ of held!()) n++; return n; })()'],
} as const;

const MAKE = 'const make = <T,>(value: T) => () => value;';
const BOX = 'class Box<T> { constructor(readonly value: T) {} get = () => this.value; read() { return this.value; } }';

/** By name: what keeps it, what the module of the component declares, what it hands over. */
const SAID: Record<string, readonly [keeps: keyof typeof KEEPS, declares: string, hands: string]> = {
  arrow: ['getter', MAKE, 'make(account)'],
  declared: ['getter', 'function make<T>(value: T) { const get = () => value; return get; }', 'make(account)'],
  constant: ['getter', MAKE, 'made'],
  member: ['getter', 'const make = <T,>(of: { item: T }) => () => of.item;', 'make({ item: account })'],
  ofGetter: ['getter', 'const make = <T,>(get: () => T) => () => get();', 'make(() => account)'],
  once: [
    'getter',
    'const make = <T,>(get: () => T) => { let kept: T | undefined; return () => (kept ??= get()); };',
    'make(() => account)',
  ],
  through: [
    'getter',
    `const inner = <T,>(value: T) => () => value; const make = <T,>(value: T) => inner(value);`,
    'make(account)',
  ],
  hook: [
    'getter',
    'const useLatest = <T,>(value: T) => { const ref = useRef(value); return useCallback(() => ref.current, []); };',
    'latest',
  ],
  classMember: ['getter', BOX, 'new Box(account).get'],
  classMethod: ['getter', BOX, '() => box.read()'],
  object: ['object', 'const make = <T,>(value: T) => ({ get: () => value });', 'make(account)'],
  inObject: ['object', MAKE, '{ get: make(account) }'],
  inResult: ['item', 'const make = <T,>(value: T) => () => ({ item: value });', 'make(account)'],
  promise: ['promise', 'const make = <T,>(value: T) => async () => value;', 'make(account)'],
  generator: ['iterator', '', 'function* () { yield account; }'],
  generatorSpread: ['iterable', '', 'function* () { yield account; }'],
  generatorLoop: ['loop', '', 'function* () { yield account; }'],
  generatorOfList: ['iterable', '', 'function* () { yield* accounts; }'],
  generatorNamed: ['iterable', '', 'each'],
  generatorMade: ['iterable', 'function make<T>(value: T) { return function* () { yield value; }; }', 'make(account)'],
};
const QUIET: typeof SAID = {
  unread: ['unread', MAKE, 'make(account)'],
  ignored: ['ignored', MAKE, 'make(account)'],
  compared: ['compared', MAKE, 'make(account)'],
  otherMember: ['other', 'const make = <T,>(value: T) => () => ({ count: 1, item: value });', 'make(account)'],
  plainObject: ['getter', MAKE, 'make({ imageUrl: account.name })'],
  plainField: ['compared', MAKE, 'make(account.name)'],
  generatorPlain: ['iterable', '', 'function* () { yield { imageUrl: account.name }; }'],
  generatorCounted: ['counted', '', 'function* () { yield account; }'],
};

const LOCALS: Record<string, string> = {
  made: 'const made = make(account);',
  latest: 'const latest = useLatest(account);',
  'box.read': 'const box = new Box(account);',
  each: 'function* each() { yield account; }',
};

/** The module of the component, and the one that keeps what it hands over. */
function project(name: string, [keeps, declares, hands]: (typeof SAID)[string]): Record<string, string> {
  const [type, read] = KEEPS[keeps];
  const local = Object.entries(LOCALS).find(([used]) => new RegExp(`(^|\\s)${used}\\b`).test(hands))?.[1] ?? '';
  return {
    [`${name}.helper.tsx`]: `let held: (${type}) | undefined;\nexport const hold = (one: ${type}) => { held = one; };\nexport const Show = () => <i>{${read}}</i>;\n`,
    [`${name}.tsx`]: `import { useCallback, useRef } from 'react';\nimport { startQuery } from './graphql';\nimport { hold, Show } from './${name}.helper';\nvoid [useCallback, useRef];\n${declares}
export function G() { const { account, accounts } = startQuery(); void accounts.length; ${local} hold(${hands}); return <b>{account.name}<Show /></b>; }\n`,
  };
}

describe.each<BackendName>(['typescript', 'tsrs'])(
  'a kept function whose type alone names its data, on %s',
  (backend) => {
    let result: CheckResult;
    beforeAll(async () => {
      const modules = [
        ...Object.entries(SAID),
        ...Object.entries(QUIET).map(([name, form]) => [`quiet_${name}`, form] as const),
      ];
      result = await checkProject(
        SDL,
        Object.assign({}, ...modules.map(([name, form]) => project(name, form))),
        backend,
      );
    }, compileLimit(4));
    const said = (name: string) =>
      result.diagnostics
        .filter((each) => each.severity === 'error' && new RegExp(`/${name}(\\.helper)?\\.tsx$`).test(each.file))
        .map((each) => `${each.code} ${/helper/.test(each.file) ? 'where it is read' : 'where it is handed over'}`);

    it.each(Object.keys(SAID))('%s: a read by a cast is an error', (name) => {
      expect(said(name)).toEqual(['TACTIQL1056 where it is read']);
    });
    it.each(Object.keys(QUIET))('%s: says nothing where no field is read', (name) => {
      expect(said(`quiet_${name}`)).toEqual([]);
    });
  },
);

describe.each<BackendName>(['typescript', 'tsrs'])('the same in a project of its own, on %s', (backend) => {
  // (A check leaves out the module that keeps it, which has no type of the schema, unless it sees the function handed on.)
  it.each(['constant', 'classMember', 'inObject', 'generator', 'generatorNamed', 'generatorMade'])(
    '%s: the module that keeps it is analysed',
    async (name) => {
      const { diagnostics } = await checkProject(SDL, project(name, SAID[name]!), backend);
      expect(diagnostics.filter((each) => each.severity === 'error').map((each) => each.code)).toEqual(['TACTIQL1056']);
    },
    compileLimit(1),
  );
});
