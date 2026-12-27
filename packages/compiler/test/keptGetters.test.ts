/**
 * A function that returns query data, kept in a list, a Map or a Set, or handed to a hook that calls it, in a module that
 * names nothing of the schema. Where its result is typed `unknown`, what reads it by a cast is told the query leaves the
 * field out. Where its type names the field, the query has it, and nothing is said.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { account: Account! }
type Account { id: ID! name: String imageUrl: String }
`;

/** What the type of a kept function's result is: one that says nothing, or one that names the field. */
const HONEST = '{ imageUrl: string | null }';
const LOOSE = 'unknown';

/** How functions of type `F` are kept, and how one is taken out again to be called. */
const KEPT: Record<string, readonly [made: string, put: string, called: string]> = {
  list: ['const held: F[] = [];', 'held.push(get);', 'held[0]!()'],
  listAt: ['const held: F[] = [];', 'held.push(get);', 'held.at(0)!()'],
  map: ['const held = new Map<string, F>();', "held.set('a', get);", "held.get('a')!()"],
  // (Taken out first, called later.)
  named: ['const held: F[] = [];', 'held.push(get);', '(() => { const one = held[0]!; return one(); })()'],
  looped: ['const held: F[] = [];', 'held.push(get);', '(() => { for (const one of held) return one(); })()'],
  destructured: ['const held: F[] = [];', 'held.push(get);', '(() => { const [one] = held; return one!(); })()'],
  set: ['const held = new Set<F>();', 'held.add(get);', '[...held][0]!()'],
  record: ['const held: Record<string, F> = {};', 'held.a = get;', 'held.a!()'],
  inline: ['const held: F[] = [];', 'held.push(get);', 'held.map((one) => one())[0]'],
  inlineOfSet: ['const held = new Set<F>();', 'held.add(get);', '[...held].map((one) => one())[0]'],
  mapped: ['const held: F[] = [];', 'held.push(get);', '[1].map(held[0]!)[0]'],
};
/** Hooks that call the function they are given, and return its result. */
const HOOKS: Record<string, string> = {
  useMemo: 'React.useMemo(get, [get])',
  useState: 'React.useState(get)[0]',
  useRef: '(() => { const latest = React.useRef(get); return latest.current(); })()',
  useCallback: 'React.useCallback(get, [get])()',
  useSyncExternalStore: 'React.useSyncExternalStore(() => () => {}, get)',
};

const helpers: Record<string, string> = {};
for (const [name, [made, put, called]] of Object.entries(KEPT)) {
  const module = (type: string, shown: string) =>
    `type F = () => ${type}; ${made} export function add(get: F) { ${put} } export const Show = () => <i>{${shown}}</i>;`;
  helpers[`said_${name}`] = module(LOOSE, `(${called} as ${HONEST}).imageUrl`);
  helpers[`asked_${name}`] = module(HONEST, `(${called})?.imageUrl`);
  // (Called, and what it returns is not looked at.)
  // (What a function returns has left it: that it is only compared there is not followed.)
  if (!called.startsWith('(() =>'))
    helpers[`quiet_${name}`] = module(LOOSE, `${called} === undefined ? 'none' : 'one'`);
}
for (const [name, called] of Object.entries(HOOKS)) {
  const module = (type: string, shown: string) =>
    `export const add = (_: () => unknown) => {}; export const Show = ({ get }: { get: () => ${type} }) => <i>{${shown}}</i>;`;
  helpers[`said_${name}`] = module(LOOSE, `(${called} as ${HONEST}).imageUrl`);
  helpers[`asked_${name}`] = module(HONEST, `${called}.imageUrl`);
  // (What a function returns has left it: that it is only compared there is not followed.)
  if (!called.startsWith('(() =>'))
    helpers[`quiet_${name}`] = module(LOOSE, `${called} === undefined ? 'none' : 'one'`);
}

// Called for what they do, though each returns data: subscribers, tasks waited for.
for (const [name, body] of Object.entries({
  forEach: 'held.forEach((run) => run());',
  forEachBlock: 'held.forEach((run) => { run(); });',
  loop: 'for (const run of held) run();',
  named: 'const first = held[0]; first?.();',
  latest: 'const latest = React.useRef(held[0]); latest.current?.();',
  mapIgnored: 'held.map((run) => run());',
  all: 'void Promise.all(held.map((run) => run()));',
  allWaited:
    'void (async () => { await Promise.all(held.map(async (run) => { await run(); })); await Promise.all(held.map((run) => run())); })();',
  allThen: 'void Promise.all(held.map((run) => run())).then(() => {});',
})) {
  helpers[`quiet_${name}`] =
    `type F = () => unknown; const held: F[] = []; export function add(get: F) { held.push(get); } export const Show = () => { ${body} return null; };`;
}
// The member called is another instance's, or another function.
helpers.quiet_otherInstance = `class Box { constructor(readonly load: () => unknown) {} } export const add = (get: () => unknown) => new Box(get); const plain = new Box(() => ({ imageUrl: 'a' })); export const Show = () => <i>{(plain.load() as ${HONEST}).imageUrl}</i>;`;
helpers.quiet_otherTaken = `class Box { constructor(readonly load: () => unknown) {} } export const add = (get: () => unknown) => new Box(get); const { load } = new Box(() => ({ imageUrl: 'a' })); export const Show = () => <i>{(load() as ${HONEST}).imageUrl}</i>;`;
// Read after a cast of what each returns, or in the function given.
helpers.said_castEach = `type F = () => unknown; const held: F[] = []; export function add(get: F) { held.push(get); } export const Show = () => <i>{held.map((one) => one() as ${HONEST})[0]!.imageUrl}</i>;`;
helpers.said_allEach = `type F = () => unknown; const held: F[] = []; export function add(get: F) { held.push(get); } export const Show = () => null; export const load = async () => ((await Promise.all(held.map((one) => one())))[0] as ${HONEST}).imageUrl;`;
helpers.said_readEach = `type F = () => unknown; const held: F[] = []; export function add(get: F) { held.push(get); } export const Show = () => <i>{held.map((one) => (one() as ${HONEST}).imageUrl)}</i>;`;

const modules: Record<string, string> = {};
for (const [name, helper] of Object.entries(helpers)) {
  const hook = name.split('_')[1]! in HOOKS;
  modules[`${name}.helper.tsx`] = `import * as React from 'react';\n${helper}\nvoid React;\n`;
  modules[`${name}.tsx`] = `import { startQuery } from './graphql';
import { add, Show } from './${name}.helper';
export function G() { const q = startQuery(); ${hook ? 'void add;' : 'add(() => q.account);'} return <b>{q.account.name}${hook ? '<Show get={() => q.account} />' : '<Show />'}</b>; }
`;
}

describe.each<BackendName>(['typescript', 'tsrs'])('a kept function that returns query data, on %s', (backend) => {
  let result: CheckResult;
  beforeAll(async () => {
    result = await checkProject(SDL, modules, backend);
  }, compileLimit(5));
  const codes = (name: string) =>
    result.diagnostics
      .filter((each) => each.severity === 'error' && new RegExp(`/${name}(\\.helper)?\\.tsx$`).test(each.file))
      .map((each) => each.code);
  const asked = (name: string) => result.operations.find((each) => each.name.startsWith(`${name}_`))?.document;
  const named = (kind: string) =>
    Object.keys(helpers)
      .filter((name) => name.startsWith(`${kind}_`))
      .map((name) => name.slice(kind.length + 1));

  it.each(named('said'))('%s: a read by a cast is an error', (name) => {
    expect(codes(`said_${name}`)).toEqual(['TACTIQL1056']);
  });
  // (Not where a member, a ref or `useCallback` is called by its name: refused whatever its type, though the query has the field.)
  it.each(named('asked').filter((name) => !['record', 'useRef', 'useCallback'].includes(name)))(
    '%s: a type that names the field has it in the query',
    (name) => {
      expect(codes(`asked_${name}`)).toEqual([]);
      expect(asked(`asked_${name}`)).toContain('imageUrl');
    },
  );
  it.each(named('quiet'))('%s: a call whose result is not read says nothing', (name) => {
    expect(codes(`quiet_${name}`)).toEqual([]);
    expect(asked(`quiet_${name}`)).toBeDefined();
  });
});
