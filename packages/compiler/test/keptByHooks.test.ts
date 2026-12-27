/**
 * A function `useCallback` or `useMemo` keeps, called by the name of what holds it (`const pick = useCallback(() => q.account, [q])`,
 * `pick().imageUrl`), also handed out by a hook of another module: what is read of what it returns is asked for, as of the plain
 * function. Where the compiler cannot tell which function runs, the read is an error.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { account: Account! accounts: [Account!]! }
type Account { id: ID! name: String imageUrl: String owner: Account }
`;
/** Beside the component, in it, and what it shows. */
type Form = readonly [declared: string, body: string, shown: string];

/** The query asks for `imageUrl`. */
const ASKED: Record<string, Form> = {
  call: ['', 'const f = React.useCallback(() => q.account, [q]);', '{f().imageUrl}'],
  named: ["import { useCallback as keep } from 'react';", 'const f = keep(() => q.account, [q]);', '{f().imageUrl}'],
  arg: ['', 'const f = React.useCallback((n: number) => q.accounts[n], [q]);', '{f(1)?.imageUrl}'],
  inEvent: [
    '',
    'const f = React.useCallback(() => q.account, [q]);',
    '<b onClick={() => console.log(f().imageUrl)} />',
  ],
  memo: ['', 'const f = React.useMemo(() => () => q.account, [q]);', '{f().imageUrl}'],
  memoBlock: ['', 'const f = React.useMemo(() => { return () => q.account; }, [q]);', '{f().imageUrl}'],
  memoTwo: [
    '',
    'const f = React.useMemo(() => { if (n) return () => q.account; return () => q.accounts[0]!; }, [q]);',
    '{f().imageUrl}',
  ],
  memoCond: ['', 'const f = React.useMemo(() => n ? () => q.account : () => q.accounts[0]!, [q]);', '{f().imageUrl}'],
  cbCond: ['', 'const f = React.useCallback(n ? () => q.account : () => q.accounts[0]!, [q]);', '{f().imageUrl}'],
  cbOfConst: ['', 'const g = () => q.account; const f = React.useCallback(g, [q]);', '{f().imageUrl}'],
  cbOfCb: [
    '',
    'const g = React.useCallback(() => q.account, [q]); const f = React.useCallback(g, [g]);',
    '{f().imageUrl}',
  ],
  cbUsesCb: [
    '',
    'const g = React.useCallback(() => q.account, [q]); const f = React.useCallback(() => g(), [g]);',
    '{f().imageUrl}',
  ],
  cbUsesCbField: [
    '',
    'const g = React.useCallback(() => q.account, [q]); const f = React.useCallback(() => g().imageUrl, [g]);',
    '{f()}',
  ],
  memoObj: ['', 'const o = React.useMemo(() => ({ get: () => q.account }), [q]);', '{o.get().imageUrl}'],
  memoObjCb: ['', 'const get = React.useCallback(() => q.account, [q]); const o = { get };', '{o.get().imageUrl}'],
  objCb: ['', 'const o = { get: React.useCallback(() => q.account, [q]) };', '{o.get().imageUrl}'],
  hook: [
    'const useGet = () => { const q = startQuery(); return React.useCallback(() => q.account, [q]); };',
    'const f = useGet();',
    '{f().imageUrl}',
  ],
  hookObj: [
    'const useGet = () => { const q = startQuery(); const get = React.useCallback(() => q.account, [q]); return { get }; };',
    'const { get } = useGet();',
    '{get().imageUrl}',
  ],
  hookObj2: [
    'const useGet = () => { const q = startQuery(); const get = React.useCallback(() => q.account, [q]); return { get }; };',
    'const o = useGet();',
    '{o.get().imageUrl}',
  ],
  childWhole: [
    "const Child = ({ a }: { a: import('./graphql').Account }) => <i>{a.imageUrl}</i>;",
    'const f = React.useCallback(() => q.account, [q]);',
    '<Child a={f()} />',
  ],
  destr: ['', 'const f = React.useCallback(() => q.account, [q]); const { imageUrl } = f();', '{imageUrl}'],
  list: ['', 'const f = React.useCallback(() => q.accounts, [q]);', '{f().map((a) => a.imageUrl)}'],
  find: [
    '',
    'const f = React.useCallback((id: string) => q.accounts.find((a) => a.id === id), [q]);',
    "{f('1')?.imageUrl}",
  ],
  opt: ['', 'const f = React.useCallback(() => q.account, [q]);', '{f?.().imageUrl}'],
  async_: [
    '',
    'const f = React.useCallback(async () => q.account, [q]);',
    '<b onClick={async () => console.log((await f()).imageUrl)} />',
  ],
  then: [
    '',
    'const f = React.useCallback(async () => q.account, [q]);',
    '<b onClick={() => void f().then((a) => console.log(a.imageUrl))} />',
  ],
  effect: [
    '',
    'const f = React.useCallback(() => q.account, [q]); React.useEffect(() => { document.title = String(f().imageUrl); }, [f]);',
    '1',
  ],
  holds: ['', 'const f = React.useCallback(() => ({ a: q.account }), [q]);', '{f().a.imageUrl}'],
  twice: ['', 'const f = React.useCallback(() => q.account, [q]);', '{f().name}{f().imageUrl}'],
  param: [
    '',
    "const f = React.useCallback((a: import('./graphql').Account) => a.owner, []);",
    '{f(q.account)?.imageUrl}',
  ],
  same_: ['', "const f = React.useCallback((a: import('./graphql').Account) => a, []);", '{f(q.account).imageUrl}'],
  cast: [
    '',
    'const f = React.useCallback((() => q.account) as () => import("./graphql").Account, [q]);',
    '{f().imageUrl}',
  ],
  castAfter: [
    '',
    'const f = React.useCallback(() => q.account, [q]) as () => import("./graphql").Account;',
    '{f().imageUrl}',
  ],
  typed: [
    '',
    'const f: () => import("./graphql").Account = React.useCallback(() => q.account, [q]);',
    '{f().imageUrl}',
  ],
  generic: [
    '',
    'const f = React.useCallback(<K extends "name" | "imageUrl">(k: K) => q.account[k], [q]);',
    "{f('imageUrl')}",
  ],
  nullish: ['', 'const f = React.useMemo(() => n ? () => q.account : undefined, [q]);', '{f?.().imageUrl}'],
  inner: ['', 'function g() { return q.account; } const f = React.useCallback(g, [q]);', '{f().imageUrl}'],
  fnExpr: ['', 'const f = React.useCallback(function pick() { return q.account; }, [q]);', '{f().imageUrl}'],
  plainNull: ['', 'const f = n ? () => q.account : undefined;', '{f?.().imageUrl}'],
  plainCurried: ['', 'const f = (m: number) => () => q.accounts[m];', '{f(1)()?.imageUrl}'],
  plainIife: ['', '', '{(() => q.account)().imageUrl}'],
  plainMemoless: ['', 'const o = { get: () => q.account };', '{o.get().imageUrl}'],
  deferred: ['', 'const f = React.useCallback(() => q.account, [q]); const g = f;', '{g().imageUrl}'],
  mapCb: ['', 'const f = React.useCallback((n: number) => q.accounts[n], [q]);', '{[1, 2].map((n) => f(n)?.imageUrl)}'],
  mapPass: [
    '',
    'const f = React.useCallback((n: number) => q.accounts[n], [q]);',
    '{[1, 2].map(f).map((a) => a?.imageUrl)}',
  ],
};

/** The compiler cannot tell which function runs, or its call has no name to read it through. */
const REFUSED: Record<string, Form> = {
  child: [
    "const Child = ({ get }: { get: () => import('./graphql').Account }) => <i>{get().imageUrl}</i>;",
    'const f = React.useCallback(() => q.account, [q]);',
    '<Child get={f} />',
  ],
  let_: ['', 'let f = React.useCallback(() => q.account, [q]); if (n) f = () => q.accounts[0]!;', '{f().imageUrl}'],
  ref: [
    '',
    'const f = React.useCallback(() => q.account, [q]); const r = React.useRef(f); r.current = f;',
    '<b onClick={() => console.log(r.current().imageUrl)} />',
  ],
  iife: ['', '', '{React.useCallback(() => q.account, [q])().imageUrl}'],
  memoIife: ['', '', '{React.useMemo(() => () => q.account, [q])().imageUrl}'],
  curried: ['', 'const f = React.useCallback((n: number) => () => q.accounts[n], [q]);', '{f(1)()?.imageUrl}'],
  ownHook: [
    'const useCallback = <T,>(f: T, _d: unknown[]) => f;',
    'const f = useCallback(() => q.account, [q]);',
    '{f().imageUrl}',
  ],
  ownHook2: [
    "const useCallback = (f: () => unknown, _d: unknown[]) => { void f; return () => null as never as import('./graphql').Account; };",
    'const f = useCallback(() => 1, [q]);',
    '{f().imageUrl}',
  ],
};

/** A module `H`, and a component of another one that calls what it gives. */
const ACROSS: Record<string, Form> = {
  obj: [
    'export const useGet = () => { const q = startQuery(); const get = React.useCallback(() => q.account, [q]); return { get }; };',
    'const { get } = H.useGet();',
    '{get().imageUrl}',
  ],
  obj2: [
    'export const useGet = () => { const q = startQuery(); const get = React.useCallback(() => q.account, [q]); return { get }; };',
    'const o = H.useGet();',
    '{o.get().imageUrl}',
  ],
  objIn: [
    'export const useGet = () => { const q = startQuery(); return { get: React.useCallback(() => q.account, [q]) }; };',
    'const { get } = H.useGet();',
    '{get().imageUrl}',
  ],
  objIn2: [
    'export const useGet = () => { const q = startQuery(); return { get: React.useCallback(() => q.account, [q]) }; };',
    'const o = H.useGet();',
    '{o.get().imageUrl}',
  ],
  objPlain: [
    'export const useGet = () => { const q = startQuery(); return { get: () => q.account }; };',
    'const { get } = H.useGet();',
    '{get().imageUrl}',
  ],
  objPlain2: [
    'export const useGet = () => { const q = startQuery(); const get = () => q.account; return { get }; };',
    'const o = H.useGet();',
    '{o.get().imageUrl}',
  ],
  objMeth: [
    'export const useGet = () => { const q = startQuery(); return { get() { return q.account; } }; };',
    'const o = H.useGet();',
    '{o.get().imageUrl}',
  ],
  memoed: [
    'export const useGet = () => { const q = startQuery(); return React.useMemo(() => ({ get: () => q.account }), [q]); };',
    'const o = H.useGet();',
    '{o.get().imageUrl}',
  ],
  memoed2: [
    'export const useGet = () => { const q = startQuery(); const get = React.useCallback(() => q.account, [q]); return React.useMemo(() => ({ get }), [get]); };',
    'const { get } = H.useGet();',
    '{get().imageUrl}',
  ],
  direct: [
    'export const useGet = () => { const q = startQuery(); return React.useCallback(() => q.account, [q]); };',
    'const get = H.useGet();',
    '{get().imageUrl}',
  ],
  directPlain: [
    'export const useGet = () => { const q = startQuery(); return () => q.account; };',
    'const get = H.useGet();',
    '{get().imageUrl}',
  ],
  directNamed: [
    'export const useGet = () => { const q = startQuery(); const get = () => q.account; return get; };',
    'const get = H.useGet();',
    '{get().imageUrl}',
  ],
  typed: [
    "export interface Api { get: () => import('./graphql').Account } export const useGet = (): Api => { const q = startQuery(); const get = React.useCallback(() => q.account, [q]); return { get }; };",
    'const o = H.useGet();',
    '{o.get().imageUrl}',
  ],
  modPlain: [
    "let q0: import('./graphql').Query; export const useSet = () => { q0 = startQuery(); }; export const get = () => q0.account;",
    'H.useSet();',
    '{H.get().imageUrl}',
  ],
  modCbSame: [
    "let q0: import('./graphql').Query; export const useSet = () => { q0 = startQuery(); }; export const get = React.useCallback(() => q0.account, []); export const useName = () => { useSet(); return get().imageUrl; };",
    'const n = H.useName();',
    '{n}',
  ],
  modPlainSame: [
    "let q0: import('./graphql').Query; export const useSet = () => { q0 = startQuery(); }; export const get = () => q0.account; export const useName = () => { useSet(); return get().imageUrl; };",
    'const n = H.useName();',
    '{n}',
  ],
  modField: [
    "let q0: import('./graphql').Query; export const useSet = () => { q0 = startQuery(); }; export const useN = () => { useSet(); return q0.account.imageUrl; };",
    'const n = H.useN();',
    '{n}',
  ],
  fnMod: [
    'export const useIn = () => { const q = startQuery(); const get = React.useCallback(() => q.account, [q]); const o = { get, q }; return o; };',
    'const o = H.useIn();',
    '{o.get().imageUrl}',
  ],
  destrLate: [
    'export const useGet = () => { const q = startQuery(); const get = React.useCallback(() => q.account, [q]); return { get }; };',
    'const o = H.useGet(); const { get: g } = o;',
    '{g().imageUrl}',
  ],
  calledHeld: [
    'export const useGet = () => { const q = startQuery(); const get = React.useCallback(() => q.account, [q]); return { get }; };',
    'const o = H.useGet(); const a = o.get();',
    '{a.imageUrl}',
  ],
  inEvent: [
    'export const useGet = () => { const q = startQuery(); const get = React.useCallback(() => q.account, [q]); return { get }; };',
    'const { get } = H.useGet();',
    '<b onClick={() => console.log(get().imageUrl)} />',
  ],
  byArg: [
    'export const useGet = () => { const q = startQuery(); const get = React.useCallback((id: string) => q.accounts.find((a) => a.id === id), [q]); return { get }; };',
    'const { get } = H.useGet();',
    "{get('1')?.imageUrl}",
  ],
  klass: [
    'export const useGet = () => { const q = startQuery(); const get = React.useMemo(() => () => q.account, [q]); return { get }; };',
    'const { get } = H.useGet();',
    '{get().imageUrl}',
  ],
};
const REFUSED_ACROSS: Record<string, Form> = {
  tuple: [
    'export const useGet = () => { const q = startQuery(); const get = React.useCallback(() => q.account, [q]); return [get] as const; };',
    'const [get] = H.useGet();',
    '{get().imageUrl}',
  ],
  modCb: [
    "let q0: import('./graphql').Query; export const useSet = () => { q0 = startQuery(); }; export const get = React.useCallback(() => q0.account, []);",
    'H.useSet();',
    '{H.get().imageUrl}',
  ],
};

const together: Record<string, string> = {};
for (const [name, [declared, body, shown]] of Object.entries({ ...ASKED, ...REFUSED })) {
  together[`${name}.tsx`] = `import * as React from 'react';
import { startQuery } from './graphql';
${declared}
export function G({ n }: { n?: boolean }) { const q = startQuery(); ${body} void [q, n]; return <b>${shown}</b>; }
void React;
`;
}
for (const [name, [declared, body, shown]] of Object.entries({ ...ACROSS, ...REFUSED_ACROSS })) {
  together[`of_${name}.ts`] = `import * as React from 'react';
import { startQuery } from './graphql';
${declared}
void React;
`;
  together[`${name}_reads.tsx`] = `import * as H from './of_${name}';
${/^n[A-Z]/.test(name) ? `import { get } from './of_${name}';` : ''}
export function G() { ${body} return <b>${shown}</b>; }
`;
}

describe.each<BackendName>(['typescript', 'tsrs'])('a function a hook of React keeps, on %s', (backend) => {
  let result: CheckResult;
  beforeAll(async () => {
    result = await checkProject(SDL, together, backend);
  }, compileLimit(8));
  const errors = (...files: string[]) =>
    result.diagnostics
      .filter((each) => each.severity === 'error' && files.some((file) => each.file.endsWith(`/${file}`)))
      .map((each) => `${each.code} ${each.message}`);
  const asked = (start: string) =>
    result.operations
      .filter((each) => each.name.startsWith(start))
      .map((each) => each.document)
      .join('\n');

  it.each(Object.keys(ASKED))('%s: the call is read', (name) => {
    expect(errors(`${name}.tsx`)).toEqual([]);
    expect(asked(name)).toContain('imageUrl');
  });
  it.each(Object.keys(ACROSS))('%s: a call in another module is read', (name) => {
    expect(errors(`of_${name}.ts`, `${name}_reads.tsx`)).toEqual([]);
    expect(asked(`of_${name}`)).toContain('imageUrl');
  });
  it.each(Object.keys(REFUSED))('%s is an error', (name) => {
    expect(errors(`${name}.tsx`)).toEqual([expect.stringMatching(/^TACTIQL1001 /)]);
  });
  it.each(Object.keys(REFUSED_ACROSS))('%s is an error in the module that reads', (name) => {
    expect(errors(`of_${name}.ts`, `${name}_reads.tsx`)).toEqual([expect.stringMatching(/^TACTIQL1001 /)]);
  });

  it('says where a function without a name is, and to name it', () => {
    expect(errors('iife.tsx')[0]).toContain('may run a function without a name (iife.tsx:4:');
    expect(errors('iife.tsx')[0]).toContain(
      'keep the function in a const (const read = () => ...) and call it by that name (read())',
    );
  });
});
