/**
 * Data handed to where TypeScript forgets what it is: a Map of `unknown`, a prop or a context typed `any`, an object
 * handed to one, an element's props. Code there names what it reads itself, by a cast or by `any`, so the query cannot
 * know of it from the types: each such read is in the query, or an error says it is not. Where nothing takes the data
 * out again, nothing is said.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { account: Account! accounts: [Account!]! }
type Account { id: ID! name: String imageUrl: String owner: Account }
`;
/** What the code says of the data where its type says nothing. */
const S = '{ imageUrl: string | null }';
const read = (value: string) => `<i>{(${value} as ${S} | undefined)?.imageUrl}</i>`;

/** Containers whose values are typed so they say nothing: how one is made, filled, and read. */
const CONTAINERS: Record<string, readonly [made: string, put: string, taken: string]> = {
  map: ['new Map<string, unknown>()', "held.set('a', q.account);", "held.get('a')"],
  mapObject: ['new Map<string, object>()', "held.set('a', q.account);", "held.get('a')"],
  mapHolding: ['new Map<string, unknown>()', "held.set('a', { x: q.account });", "(held.get('a') as { x: unknown }).x"],
  mapValues: ['new Map<string, unknown>()', "held.set('a', q.account);", '[...held.values()][0]'],
  set: ['new Set<unknown>()', 'held.add(q.account);', '[...held][0]'],
  weak: ['new WeakMap<object, unknown>()', 'held.set(KEY, q.account);', 'held.get(KEY)'],
  list: ['[] as unknown[]', 'held.push(q.account);', 'held[0]'],
  listIndex: ['[] as unknown[]', 'held[0] = q.account;', 'held[0]'],
  record: ['{} as Record<string, unknown>', 'held.a = q.account;', 'held.a'],
  recordKeyed: ['{} as Record<string, unknown>', 'held[q.account.id] = q.account;', 'Object.values(held)[0]'],
};

/** A module that names nothing of the schema, what the component takes of it, what it does with it, and what it shows. */
type Case = readonly [module: string, names: string, body: string, shown: string];
const SHOW = '<Show v={q.account} />';
const KIDS = 'children: React.ReactNode';
const PROVIDED = '<Prov v={q.account}><Show /></Prov>';
const ANY = 'export const X = React.createContext<any>(null);';
const UNKNOWN = 'export const X = React.createContext<{ v: unknown } | null>(null);';
const FROM_ANY = 'export const Show = () => <i>{React.useContext(X).v.imageUrl}</i>;';
const FROM_UNKNOWN = `export const Show = () => ${read('React.useContext(X)?.v')};`;
const LEAF = '<Show><Leaf a={q.account} /></Show>';

/** Read where the compiler does not follow it: an error says so. */
const SAID: Record<string, Case> = {
  helperObject: [
    'const g = (x: any) => x.v.imageUrl as string; export const f = (v: { id: string }) => g({ v });',
    'f',
    '',
    '{f(q.account)}',
  ],
  propObject: [
    'const Cell = (p: { x: any }) => <i>{p.x.v.imageUrl}</i>; export const Show = ({ v }: { v: { id: string } }) => <Cell x={{ v }} />;',
    'Show',
    '',
    SHOW,
  ],
  // An object that holds it, given to a context typed any: by a component typed by its own type parameter, or by some of its fields.
  providerGeneric: [
    `${ANY} export const Prov = <T,>({ v, children }: { v: T; ${KIDS} }) => <X.Provider value={{ v }}>{children}</X.Provider>; ${FROM_ANY}`,
    'Prov, Show',
    '',
    PROVIDED,
  ],
  providerProps: [
    `${ANY} export function Prov<T>(p: { v: T; ${KIDS} }) { return <X.Provider value={{ v: p.v }}>{p.children}</X.Provider>; } ${FROM_ANY}`,
    'Prov, Show',
    '',
    PROVIDED,
  ],
  providerRest: [
    `${ANY} export function Prov<T>({ children, ...p }: { v: T; ${KIDS} }) { return <X.Provider value={p}>{children}</X.Provider>; } ${FROM_ANY}`,
    'Prov, Show',
    '',
    PROVIDED,
  ],
  providerNamed: [
    `${ANY} const { Provider } = X; export const Prov = ({ v, children }: { v: { id: string }; ${KIDS} }) => <Provider value={{ v }}>{children}</Provider>; ${FROM_ANY}`,
    'Prov, Show',
    '',
    PROVIDED,
  ],
  providerMemo: [
    `${ANY} export const Prov = ({ v, children }: { v: { id: string }; ${KIDS} }) => { const value = React.useMemo(() => ({ v }), [v]); return <X.Provider value={value}>{children}</X.Provider>; }; ${FROM_ANY}`,
    'Prov, Show',
    '',
    PROVIDED,
  ],
  providerBounded: [
    `${ANY} export const Prov = <T extends { id: string },>({ v, children }: { v: T; ${KIDS} }) => <X.Provider value={{ v }}>{children}</X.Provider>; ${FROM_ANY}`,
    'Prov, Show',
    '',
    PROVIDED,
  ],
  providerList: [
    `${ANY} export const Prov = <T,>({ rows, children }: { rows: T[]; ${KIDS} }) => <X.Provider value={rows}>{children}</X.Provider>; export const Show = () => <i>{React.useContext(X)[0].imageUrl}</i>;`,
    'Prov, Show',
    '',
    '<Prov rows={q.accounts}><Show /></Prov>',
  ],
  providerMember: [
    `${UNKNOWN} export const Prov = <T,>({ v, children }: { v: T; ${KIDS} }) => <X.Provider value={{ v }}>{children}</X.Provider>; ${FROM_UNKNOWN}`,
    'Prov, Show',
    '',
    PROVIDED,
  ],
  propHolding: [
    'const Cell = (p: { x: any }) => <i>{p.x.v.imageUrl}</i>; export const Show = <T,>({ v }: { v: T }) => <Cell x={{ v }} />;',
    'Show',
    '',
    SHOW,
  ],
  propsSpread: [
    'const Cell = (p: any) => <i>{p.v.imageUrl}</i>; export const Show = <T,>(p: { v: T }) => <Cell {...p} />;',
    'Show',
    '',
    SHOW,
  ],
  // Given back without its type.
  returnedAny: ['export const f = <T,>(x: T) => x as any;', 'f', '', '{f(q.account).imageUrl}'],
  returnedHolding: ['export const f = <T,>(x: T): any => ({ x });', 'f', '', '{f(q.account).x.imageUrl}'],
  returnedProxy: [
    'export const f = <T extends object,>(x: T) => new Proxy(x, {}) as any;',
    'f',
    '',
    '{f(q.account).imageUrl}',
  ],
  returnedMember: [
    `export const f = <T,>(v: T): { v: unknown } => ({ v }); export const Show = (p: { b: { v: unknown } }) => ${read('p.b.v')};`,
    'f, Show',
    '',
    '<Show b={f(q.account)} />',
  ],
  thrown: [
    "export const f = (v: { id: string }) => { throw { v }; }; export const g = (r: () => void) => { try { r(); } catch (e) { return (e as any).v.imageUrl as string; } return ''; };",
    'f, g',
    '',
    '{g(() => f(q.account))}',
  ],
  // The props of the element a component is given.
  elementCast: [
    `export const Show = ({ children }: { children: React.ReactElement }) => <i>{(children.props as { a: ${S} }).a.imageUrl}</i>;`,
    'Show',
    '',
    LEAF,
  ],
  elementPattern: [
    `export const Show = ({ children }: { children: React.ReactElement }) => { const { a } = children.props as { a: ${S} }; return <i>{a.imageUrl}</i>; };`,
    'Show',
    '',
    LEAF,
  ],
  elementTyped: [
    `export const Show = ({ children }: { children: React.ReactElement<{ a: ${S} }> }) => <i>{children.props.a.imageUrl}</i>;`,
    'Show',
    '',
    LEAF,
  ],
  elementMapped: [
    `export const Show = ({ children }: { children: React.ReactNode }) => <i>{React.Children.map(children, (c) => React.isValidElement<{ a: ${S} }>(c) ? c.props.a.imageUrl : null)}</i>;`,
    'Show',
    '',
    LEAF,
  ],
};

/** Read where the compiler does follow it: the query asks for the field. */
const ASKED: Record<string, Case> = {
  filledByHelper: [
    `const held = new Map<string, unknown>(); export const put = (v: { id: string }) => { held.set(v.id, v); }; export const Show = () => ${read("held.get('a')")};`,
    'put, Show',
    'put(q.account);',
    '<Show />',
  ],
  prop: [
    'const Cell = (p: { x: any }) => <i>{p.x.imageUrl}</i>; export const Show = <T,>({ v }: { v: T }) => <Cell x={v} />;',
    'Show',
    '',
    SHOW,
  ],
  propUnknown: [
    `const Cell = (p: { x: unknown }) => ${read('p.x')}; export const Show = <T,>({ v }: { v: T }) => <Cell x={v} />;`,
    'Show',
    '',
    SHOW,
  ],
  propBounded: [
    'const Cell = (p: { x: any }) => <i>{p.x.imageUrl}</i>; export const Show = <T extends { id: string },>({ v }: { v: T }) => <Cell x={v} />;',
    'Show',
    '',
    SHOW,
  ],
  propList: [
    'const Cell = (p: { x: any }) => <i>{p.x[0].imageUrl}</i>; export const Show = <T,>({ v }: { v: T[] }) => <Cell x={v} />;',
    'Show',
    '',
    '<Show v={q.accounts} />',
  ],
  propListMade: [
    'const Cell = (p: { x: any }) => <i>{p.x[0].imageUrl}</i>; export const Show = ({ v }: { v: { id: string } }) => <Cell x={[v]} />;',
    'Show',
    '',
    SHOW,
  ],
  propObjectUnknown: [
    `const Cell = (p: { x: unknown }) => <i>{(p.x as { v: ${S} }).v.imageUrl}</i>; export const Show = ({ v }: { v: { id: string } }) => <Cell x={{ v }} />;`,
    'Show',
    '',
    SHOW,
  ],
  providerMember: [
    `${UNKNOWN} export const Prov = ({ v, children }: { v: { id: string }; ${KIDS} }) => <X.Provider value={{ v }}>{children}</X.Provider>; ${FROM_UNKNOWN}`,
    'Prov, Show',
    '',
    PROVIDED,
  ],
  providerTyped: [
    `export const X = React.createContext<{ v: ${S} } | null>(null); export const Prov = <T extends ${S},>({ v, children }: { v: T; ${KIDS} }) => <X.Provider value={{ v }}>{children}</X.Provider>; export const Show = () => <i>{React.useContext(X)?.v.imageUrl}</i>;`,
    'Prov, Show',
    '',
    PROVIDED,
  ],
  returned: ['export const f = <T extends object,>(x: T) => new Proxy(x, {});', 'f', '', '{f(q.account).imageUrl}'],
};

/** Nothing reads a field of it there: nothing is said. */
const QUIET: Record<string, Case> = {
  compared: [
    'const Cell = (p: { x: unknown }) => <i>{String(!!p.x)}</i>; export const Show = <T,>({ v }: { v: T }) => <Cell x={v} />;',
    'Show',
    '',
    SHOW,
  ],
  besideMember: [
    'export const X = React.createContext<{ v: unknown; on: boolean } | null>(null); export const Prov = <T,>({ v, children }: { v: T; children: React.ReactNode }) => <X.Provider value={{ v, on: true }}>{children}</X.Provider>; export const Show = () => <i>{React.useContext(X)?.on}</i>;',
    'Prov, Show',
    '',
    PROVIDED,
  ],
  returnedNumber: ['export const f = <T,>(x: T): any => { console.log(!!x); return 1; };', 'f', '', '{f(q.account)}'],
  elementTitle: [
    'export const Show = ({ children }: { children: React.ReactElement<{ title: string }> }) => <i>{children.props.title}</i>;',
    'Show',
    '',
    LEAF,
  ],
  elementCloned: [
    'export const Show = ({ children, ...own }: { children: React.ReactElement; className?: string }) => React.cloneElement(children, { ...own, ...(children.props as object) });',
    'Show',
    '',
    LEAF,
  ],
  elementShown: [
    'export const Show = ({ children }: { children: React.ReactElement<{ children?: React.ReactNode; style?: React.CSSProperties }> }) => <i style={children.props.style}>{children.props.children}</i>;',
    'Show',
    '',
    LEAF,
  ],
};

const KEY = 'const KEY = {};';
for (const [name, [made, put, taken]] of Object.entries(CONTAINERS)) {
  const module = `export ${KEY} export const held = ${made};`;
  SAID[`module_${name}`] = [
    `${module} export const Show = () => ${read(taken)};`,
    'KEY, held, Show',
    `void KEY; ${put}`,
    '<Show />',
  ];
  // (A list made and read in one function is followed.)
  (name.startsWith('list') ? ASKED : SAID)[`local_${name}`] = [
    'export const KEY = {};',
    'KEY',
    `void KEY; const held = ${made}; ${put}`,
    read(taken),
  ];
  SAID[`member_${name}`] = [
    `export ${KEY} export const box = { held: ${made} }; export const Show = () => ${read(taken.replace(/\bheld\b/g, 'box.held'))};`,
    'KEY, box, Show',
    `void KEY; ${put.replace(/\bheld\b/g, 'box.held')}`,
    '<Show />',
  ];
  QUIET[`unread_${name}`] = [module, 'KEY, held', `void KEY; ${put}`, ''];
}

const modules: Record<string, string> = {};
for (const [kind, cases] of Object.entries({ said: SAID, asked: ASKED, quiet: QUIET })) {
  for (const [name, [module, names, body, shown]] of Object.entries(cases)) {
    modules[`${kind}_${name}.helper.tsx`] = `import * as React from 'react';\n${module}\nvoid React;\n`;
    modules[`${kind}_${name}.tsx`] = `import * as React from 'react';
import { startQuery } from './graphql';
import { ${names} } from './${kind}_${name}.helper';
const Leaf = (_: { a: { id: string } }) => null;
export function G() { const q = startQuery(); ${body} return <b>{q.account.name}{q.accounts.map((each) => each.name)}${shown}</b>; }
void [React, Leaf];
`;
  }
}

describe.each<BackendName>(['typescript', 'tsrs'])('data handed to where its type is forgotten, on %s', (backend) => {
  let result: CheckResult;
  beforeAll(async () => {
    result = await checkProject(SDL, modules, backend);
  }, compileLimit(8));
  const errors = (name: string) =>
    result.diagnostics
      .filter((each) => each.severity === 'error' && new RegExp(`/${name}(\\.helper)?\\.tsx$`).test(each.file))
      .map((each) => `${each.code}: ${each.message}`);
  const asked = (name: string) =>
    result.operations
      .filter((each) => each.name.startsWith(`${name}_`))
      .map((each) => each.document)
      .join('\n');

  it.each(Object.keys(SAID))('%s: the read the query leaves out is an error', (name) => {
    expect(errors(`said_${name}`)).not.toEqual([]);
  });
  it.each(Object.keys(ASKED))('%s: the query asks for what is read', (name) => {
    expect(errors(`asked_${name}`)).toEqual([]);
    expect(asked(`asked_${name}`)).toContain('imageUrl');
  });
  it.each(Object.keys(QUIET))('%s: nothing is read, and nothing is said', (name) => {
    expect(errors(`quiet_${name}`)).toEqual([]);
    expect(asked(`quiet_${name}`)).not.toContain('imageUrl');
  });
});
