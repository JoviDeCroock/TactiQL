/**
 * Reads whose field no type names, through what the project itself writes: a key it casts (`'imageUrl' as keyof Known`) and
 * keeps in a class, a context, a state or a prop, and a function typed any that a generic helper runs with the data. Where the
 * field can be told the query asks for it, else the read is an error.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { account: Account! accounts: [Account!]! }
type Account { id: ID! name: String imageUrl: String owner: Account }
`;
const HEAD = `import * as React from 'react';
import { startQuery } from './graphql';
type Known = { id: string; name?: string | null };
type Key = keyof Known;
const k0 = 'imageUrl' as Key;
void [React, k0];
`;
type Form = readonly [declared: string, rendered: string];

/** The query asks for the field. */
const ASKED: Record<string, Form> = {
  kRender: [
    'const L = ({ render }: { render: (k: Key) => React.ReactNode }) => <>{render("imageUrl" as Key)}</>;',
    '<L render={(k) => q.account[k]} />',
  ],
  // (A function chosen by a key in parentheses or cast: the look for the object that keeps it never ended.)
  fnByCastKey: [
    `const shows = { add: (a: import('./graphql').Account) => a.imageUrl }; const say = (name: string, a: import('./graphql').Account) => { void name; return shows[name as keyof typeof shows]?.(a) ?? ''; };`,
    `{say('add', q.account)}`,
  ],
  fnByParenKey: [
    `const shows = { add: (a: import('./graphql').Account) => a.imageUrl }; const say = (name: string, a: import('./graphql').Account) => { void name; return shows[(name as keyof typeof shows)]?.(a) ?? ''; };`,
    `{say('add', q.account)}`,
  ],
  fnByCastLiteral: [
    `const shows = { add: (a: import('./graphql').Account) => a.imageUrl }; const say = (name: string, a: import('./graphql').Account) => { void name; return shows['add' as 'add']?.(a) ?? ''; };`,
    `{say('add', q.account)}`,
  ],
  dDirect: ['', '{q.account["imageUrl" as Key]}'],
  dConst: ['', '{q.account[k0]}'],
  dProp: [
    'const L = ({ render }: { render: (k: Key) => React.ReactNode }) => <>{render(k0)}</>;',
    '<L render={(k: Key) => q.account[k]} />',
  ],
  dArg: ['const run = (f: (k: Key) => unknown) => String(f(k0));', '{run((k) => q.account[k])}'],
  aGeneric: [
    'const h = <T,>(item: T, render?: (x: T) => unknown) => String((render ?? ((x: any) => x.imageUrl))(item));',
    '{h(q.account)}',
  ],
  aInPlace: ['const h = <T,>(item: T) => String(((x: any) => x.imageUrl)(item));', '{h(q.account)}'],
  aNamed: ['const f = (x: any) => x.imageUrl; const h = <T,>(item: T) => String(f(item));', '{h(q.account)}'],
  aForEach: [
    'const f = (x: any) => { console.log(x.imageUrl); }; const h = <T,>(all: readonly T[]) => { all.forEach(f); return all.length; };',
    '{h(q.accounts)}',
  ],
  aMap: [
    'const f = (x: any) => x.imageUrl; const h = <T,>(all: readonly T[]) => all.map(f).join();',
    '{h(q.accounts)}',
  ],
  aMapIn: ['const h = <T,>(all: readonly T[]) => all.map((x: any) => x.imageUrl).join();', '{h(q.accounts)}'],
  aFind: [
    'const f = (x: any) => x.imageUrl === "a"; const h = <T,>(all: readonly T[]) => all.filter(f).length;',
    '{h(q.accounts)}',
  ],
  sMap: [
    'type P = { id: string; imageUrl?: string | null }; const g = (x: P) => String(x.imageUrl); const h = <T extends P,>(all: readonly T[]) => all.map(g).join();',
    '{h(q.accounts)}',
  ],
  sForEach: [
    'type P = { id: string; imageUrl?: string | null }; const g = (x: P) => String(x.imageUrl); const h = <T extends P,>(all: readonly T[]) => { all.forEach(g); return all.length; };',
    '{h(q.accounts)}',
  ],
  sCall: [
    'type P = { id: string; imageUrl?: string | null }; const g = (x: P) => String(x.imageUrl); const h = <T extends P,>(item: T) => g(item);',
    '{h(q.account)}',
  ],
  sInPlace: [
    'type P = { id: string; imageUrl?: string | null }; const g = (x: P) => String(x.imageUrl); const h = <T extends P,>(item: T) => ((x: P) => String(x.imageUrl))(item);',
    '{h(q.account)}',
  ],
  sOr: [
    'type P = { id: string; imageUrl?: string | null }; const g = (x: P) => String(x.imageUrl); const h = <T extends P,>(item: T, r?: (x: T) => string) => (r ?? g)(item);',
    '{h(q.account)}',
  ],
  sOrIn: [
    'type P = { id: string; imageUrl?: string | null }; const g = (x: P) => String(x.imageUrl); const h = <T extends P,>(item: T, r?: (x: T) => string) => (r ?? ((x: P) => String(x.imageUrl)))(item);',
    '{h(q.account)}',
  ],
  sMapOr: [
    'type P = { id: string; imageUrl?: string | null }; const g = (x: P) => String(x.imageUrl); const h = <T extends P,>(all: readonly T[], r?: (x: T) => string) => all.map(r ?? g).join();',
    '{h(q.accounts)}',
  ],
  gMapT: [
    'const f = <U,>(x: U) => String((x as any).imageUrl); const h = <T,>(all: readonly T[]) => all.map(f).join();',
    '{h(q.accounts)}',
  ],
  gMapUnk: [
    'const f = (x: unknown) => String((x as { imageUrl: string }).imageUrl); const h = <T,>(all: readonly T[]) => all.map(f).join();',
    '{h(q.accounts)}',
  ],
  gFrom: [
    'const f = (x: any) => x.imageUrl; const h = <T,>(all: readonly T[]) => Array.from(all, f).join();',
    '{h(q.accounts)}',
  ],
  gMapObj: [
    'const fs = { show: (x: any) => x.imageUrl }; const h = <T,>(all: readonly T[]) => all.map(fs.show).join();',
    '{h(q.accounts)}',
  ],
  gCallObj: [
    'const fs = { show: (x: any) => x.imageUrl }; const h = <T,>(item: T) => String(fs.show(item));',
    '{h(q.account)}',
  ],
  gSort: [
    'const f = (a: any, b: any) => a.imageUrl < b.imageUrl ? 1 : -1; const h = <T,>(all: readonly T[]) => [...all].sort(f).length;',
    '{h(q.accounts)}',
  ],
  gThen: [
    'const f = (x: any) => x.imageUrl; const h = <T,>(item: T) => { void Promise.resolve(item).then(f); return ""; };',
    '{h(q.account)}',
  ],
  gThenIn: [
    'const h = <T,>(item: T) => { void Promise.resolve(item).then((x: any) => console.log(x.imageUrl)); return ""; };',
    '{h(q.account)}',
  ],
  gAwait: [
    'const f = (x: any) => x.imageUrl; const h = <T,>(item: T) => { void (async () => { const i = await Promise.resolve(item); console.log(f(i)); })(); return ""; };',
    '{h(q.account)}',
  ],
  gCond: [
    'const f = (x: any) => x.imageUrl; const h = <T,>(item: T, b = true) => String((b ? f : f)(item));',
    '{h(q.account)}',
  ],
  cbAny: [
    'const L = ({ o }: { o: Known }) => { const f = React.useCallback((a: any) => a.imageUrl, []); return <>{f(o)}</>; };',
    '<L o={q.account} />',
  ],
  cbHook: [
    'function useImage(a: Known) { const f = React.useCallback((a: any) => a.imageUrl, []); return f(a); } const L = () => { const q2 = startQuery(); return <>{useImage(q2.account)}</>; };',
    '<L />{useImage(q.account)}',
  ],
};

/** The read is an error: the function reads the data by a key it is not told. */
const SAID: Record<string, Form> = {
  kField: [
    'class Pick1 { constructor(private readonly key: Key) {} of(o: Known) { return o[this.key]; } } const p = new Pick1("imageUrl" as Key);',
    '{p.of(q.account)}',
  ],
  kFieldSet: [
    'class Pick2 { key: Key = "id"; of(o: Known) { return o[this.key]; } } const p = new Pick2(); p.key = "imageUrl" as Key;',
    '{p.of(q.account)}',
  ],
  kFieldInit: [
    'class Pick3 { key = "imageUrl" as Key; of(o: Known) { return o[this.key]; } } const p = new Pick3();',
    '{p.of(q.account)}',
  ],
  kContext: [
    'const C = React.createContext<Key>("id"); const L = ({ o }: { o: Known }) => { const k = React.useContext(C); return <>{o[k]}</>; };',
    '<C.Provider value={"imageUrl" as Key}><L o={q.account} /></C.Provider>',
  ],
  kContextDef: [
    'const C = React.createContext("imageUrl" as Key); const L = ({ o }: { o: Known }) => { const k = React.useContext(C); return <>{o[k]}</>; };',
    '<L o={q.account} />',
  ],
  kCreate: [
    'const L = ({ o, k }: { o: Known; k: Key }) => <>{o[k]}</>;',
    '{React.createElement(L, { o: q.account, k: "imageUrl" as Key })}',
  ],
  kState: [
    'const L = ({ o }: { o: Known }) => { const [k, setK] = React.useState<Key>("id"); return <button onClick={() => setK("imageUrl" as Key)}>{o[k]}</button>; };',
    '<L o={q.account} />',
  ],
  kSetter: [
    'const Pick4 = ({ set }: { set: (k: Key) => void }) => <button onClick={() => set("imageUrl" as Key)} />; const L = ({ o }: { o: Known }) => { const [k, setK] = React.useState<Key>("id"); return <>{o[k]}<Pick4 set={setK} /></>; };',
    '<L o={q.account} />',
  ],
  kPattern: ['const f = ({ [k0]: v }: Known) => v;', '{f(q.account)}'],
  kPatternP: ['const f = (k: Key, { [k]: v }: Known) => v;', '{f("imageUrl" as Key, q.account)}'],
  kLocalPat: ['const f = (o: Known) => { const { [k0]: v } = o; return v; };', '{f(q.account)}'],
};

/** Nothing is said, and the query does not ask for the field. */
const NOTHING: Record<string, Form> = {
  zField: [
    'class Pick1 { constructor(private readonly key: Key) {} of(o: Known) { return o[this.key]; } } const p = new Pick1("name");',
    '{p.of(q.account)}',
  ],
  zContext: [
    'const C = React.createContext<Key>("id"); const L = ({ o }: { o: Known }) => { const k = React.useContext(C); return <>{o[k]}</>; };',
    '<C.Provider value="name"><L o={q.account} /></C.Provider>',
  ],
  zState: [
    'const L = ({ o }: { o: Known }) => { const [k, setK] = React.useState<Key>("id"); return <button onClick={() => setK("name")}>{o[k]}</button>; };',
    '<L o={q.account} />',
  ],
  zPattern: ['const f = ({ name }: Known) => name;', '{f(q.account)}'],
  zMap: [
    'const h = <T,>(all: readonly T[], f: (x: T) => string) => all.map(f).join();',
    '{h(q.accounts, (x) => x.id)}',
  ],
  zGeneric: ['const h = <T,>(item: T, render: (x: T) => string) => render(item);', '{h(q.account, (x) => x.id)}'],
  zMapNamed: [
    'const id = (x: { id: string }) => x.id; const h = <T extends { id: string },>(all: readonly T[]) => all.map(id).join();',
    '{h(q.accounts)}',
  ],
  zCall: [
    'const id = (x: { id: string }) => x.id; const h = <T extends { id: string },>(item: T) => id(item);',
    '{h(q.account)}',
  ],
  zOr: [
    'const id = (x: { id: string }) => x.id; const h = <T extends { id: string },>(item: T, r?: (x: T) => string) => (r ?? id)(item);',
    '{h(q.account)}',
  ],
  zOrGiven: [
    'const id = (x: { id: string }) => x.id; const h = <T extends { id: string },>(item: T, r?: (x: T) => string) => (r ?? id)(item);',
    '{h(q.account, (a) => a.id)}',
  ],
  zMapOr: [
    'const id = (x: { id: string }) => x.id; const h = <T extends { id: string },>(all: readonly T[], r?: (x: T) => string) => all.map(r ?? id).join();',
    '{h(q.accounts)}',
  ],
  zAnyId: ['const f = (x: any) => x.id; const h = <T,>(all: readonly T[]) => all.map(f).join();', '{h(q.accounts)}'],
  zThen: ['const h = <T,>(item: T) => Promise.resolve(item); void h;', '{String(h(q.account.id))}'],
  zMapSame: [
    'const same = <U,>(x: U) => x; const h = <T extends { id: string },>(all: readonly T[]) => all.map(same); ',
    '{h(q.accounts).map((a) => a.name)}',
  ],
  zConst: ['const f = (_x: any) => 1; const h = <T,>(all: readonly T[]) => all.map(f).join();', '{h(q.accounts)}'],
  zString: ['const h = <T,>(all: readonly T[]) => all.map(String).length;', '{h(q.accounts)}'],
  zIdentity: [
    'const same = <U,>(x: U) => x; const h = <T,>(all: readonly T[]) => all.map(same).length;',
    '{h(q.accounts)}',
  ],
  zTableOwnKey: [
    "const fns: Record<Key, (k: Key) => void> = { id: (k) => console.log(k), name: (k) => console.log(k) }; const Cell = ({ a }: { a: import('./graphql').Account }) => { const [k, setK] = React.useState<Key>('id'); fns[k](k); return <b onClick={() => setK('name')}>{a[k]}</b>; };",
    '<Cell a={q.account} />',
  ],
  zTableOfData: [
    "const fns: Record<Key, (k: Key) => void> = { id: (k) => console.log(k), name: (k) => console.log(k) }; const Cell = ({ a }: { a: import('./graphql').Account }) => { const [k, setK] = React.useState<Key>('id'); fns[k](a[k] as Key); return <b onClick={() => setK(a[k] as Key)}>{a[k]}</b>; };",
    '<Cell a={q.account} />',
  ],
  zNextState: [
    "const next: Record<Key, Key> = { id: 'name', name: 'id' }; const Cell = ({ a }: { a: import('./graphql').Account }) => { const [k, setK] = React.useState<Key>('id');  return <b onClick={() => setK(next[k])}>{a[k]}</b>; };",
    '<Cell a={q.account} />',
  ],
  zNextLoop: [
    "const next: Record<Key, Key> = { id: 'name', name: 'id' }; const f = (o: Known) => { let k: Key = 'id'; for (let i = 0; i < 2; i++) k = next[k]; return o[k]; };",
    '{f(q.account)}',
  ],
  zNextOwnCall: [
    "const next: Record<Key, Key> = { id: 'name', name: 'id' }; const show = (o: Known, k: Key, n: number): unknown => (n ? show(o, next[k], n - 1) : o[k]);",
    "{String(show(q.account, 'id', 2))}",
  ],
};

describe.each<BackendName>(['typescript', 'tsrs'])('a field the project names where no type does, on %s', (backend) => {
  let result: CheckResult;
  beforeAll(async () => {
    const modules = Object.fromEntries(
      Object.entries({ ...ASKED, ...SAID, ...NOTHING }).map(([name, [declared, rendered]]) => [
        `${name}.tsx`,
        `${HEAD}${declared}\nexport function G() { const q = startQuery(); return <b>${rendered}</b>; }\n`,
      ]),
    );
    result = await checkProject(SDL, modules, backend);
  }, compileLimit(6));
  const errors = (name: string) =>
    result.diagnostics.filter((each) => each.severity === 'error' && each.file.endsWith(`/${name}.tsx`));
  const document = (name: string) =>
    result.operations.find((each) => each.name.toLowerCase() === `${name.toLowerCase()}_gquery`)!.document;

  it.each(Object.keys(ASKED))('%s asks for the field', (name) => {
    expect(errors(name).map((each) => each.message)).toEqual([]);
    expect(document(name)).toContain('imageUrl');
  });

  it.each(Object.keys(SAID))('%s is an error', (name) => {
    expect(errors(name).map((each) => each.code)).toEqual([expect.stringMatching(/^TACTIQL10(07|13)$/)]);
  });

  it.each(Object.keys(NOTHING))('%s asks for nothing more', (name) => {
    expect(errors(name).map((each) => each.message)).toEqual([]);
    expect(document(name)).not.toContain('imageUrl');
  });
});
