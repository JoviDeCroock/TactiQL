/**
 * Schema data given to code whose type says nothing of it: a library's component or function typed `any` or by React's own
 * types (`React.FC<{ row?: any }>`), a function that returns the data there, and an object that holds the data (`{ account }`,
 * `wrap(account)`) handed to `JSON.stringify` or to a function of the project typed `unknown`. What such code reads is in
 * no query, so each is an error, unless the project's own code names the field.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { account: Account! accounts: [Account!]! }
type Mutation { rename(id: ID!, name: String!): Account }
type Account { id: ID! slug: String name: String imageUrl: String owner: Account }
`;
const LIBRARY = {
  '../node_modules/anylib/package.json': '{"name":"anylib","version":"1.0.0","types":"index.d.ts"}',
  '../node_modules/anylib/index.d.ts': `import * as React from 'react';
export const CT: React.ComponentType<any>;
export function Fn(props: any): React.ReactElement;
export class Cls extends React.Component<any> {}
export function call(x: any): unknown;
export function callO(x: { fn: any }): unknown;
export const FC: React.FC<any>;
export const Loose: React.FC<{ row?: any; opts?: Record<string, unknown>; children?: React.ReactNode }>;
export const Known: React.FC<{ row: { id: string; imageUrl?: string | null } }>;
export const KnownC: React.ComponentType<{ row: { id: string; imageUrl?: string | null } }>;
export const FR: React.ForwardRefExoticComponent<any>;
export const Memo: React.MemoExoticComponent<React.ComponentType<any>>;
export const Lazy: React.LazyExoticComponent<React.ComponentType<any>>;
export function hoc<P>(c: React.ComponentType<P>): React.ComponentType<P>;
export function wrapAny(c: React.ComponentType<any>): React.ComponentType<any>;
export function callU(x: { fn?: () => unknown; opts?: { fn: () => unknown } }): unknown;
export const Un: React.FC<{ render: () => unknown }>;
export const Btn: React.FC<{ onPress: any; children?: any }>;
export function on(name: string, f: any): void;`,
};
type Form = readonly [declared: string, rendered: string];

/** The error each group of forms is. */
const SAID: Record<string, Record<string, Form>> = {
  TACTIQL1351: {
    json_wrap: [
      "const wrap = (a: import('./graphql').Account) => ({ kind: 'x', a });",
      '{JSON.stringify(wrap(q.account))}',
    ],
    json_arr: [
      "const wrap = (a: import('./graphql').Account) => ({ kind: 'x', a });",
      '{JSON.stringify(q.accounts.map(wrap))}',
    ],
    json_const: [
      "const wrap = (a: import('./graphql').Account) => ({ kind: 'x', a });",
      '{(() => { const w = wrap(q.account); return JSON.stringify(w); })()}',
    ],
    json_constO: ['', '{(() => { const w = { a: q.account }; return JSON.stringify(w); })()}'],
    json_deep: [
      "const wrap = (a: import('./graphql').Account) => ({ x: { list: [a] } });",
      '{JSON.stringify(wrap(q.account))}',
    ],
    json_say: [
      "const wrap = (a: import('./graphql').Account) => ({ a }); const say = (x: object) => JSON.stringify(x);",
      '{say(wrap(q.account))}',
    ],
    json_props: [
      "const Say = (p: { a: import('./graphql').Account }) => <i>{JSON.stringify(p)}</i>;",
      '<Say a={q.account} />',
    ],
    pU_lit: ['const say = (x: unknown) => JSON.stringify(x);', '{say({ a: q.account })}'],
    pU_const: [
      'const say = (x: unknown) => JSON.stringify(x);',
      '{(() => { const w = { a: q.account }; return say(w); })()}',
    ],
    pU_wrap: [
      "const say = (x: unknown) => JSON.stringify(x);const wrap = (a: import('./graphql').Account) => ({ a });",
      '{say(wrap(q.account))}',
    ],
    pU_list: [
      "const say = (x: readonly unknown[]) => JSON.stringify(x);const wrap = (a: import('./graphql').Account) => ({ a });",
      '{say(q.accounts.map(wrap))}',
    ],
    pU_jsx: ['const Say = ({ v }: { v: unknown }) => <i>{JSON.stringify(v)}</i>;', '<Say v={{ a: q.account }} />'],
    pU_jsxw: [
      "const Say = ({ v }: { v: unknown }) => <i>{JSON.stringify(v)}</i>;const wrap = (a: import('./graphql').Account) => ({ a });",
      '<Say v={wrap(q.account)} />',
    ],
    pO_lit: ['const say = (x: object) => JSON.stringify(x);', '{say({ a: q.account })}'],
    pO_const: [
      'const say = (x: object) => JSON.stringify(x);',
      '{(() => { const w = { a: q.account }; return say(w); })()}',
    ],
    pO_wrap: [
      "const say = (x: object) => JSON.stringify(x);const wrap = (a: import('./graphql').Account) => ({ a });",
      '{say(wrap(q.account))}',
    ],
    pO_list: [
      "const say = (x: readonly object[]) => JSON.stringify(x);const wrap = (a: import('./graphql').Account) => ({ a });",
      '{say(q.accounts.map(wrap))}',
    ],
    pO_jsx: ['const Say = ({ v }: { v: object }) => <i>{JSON.stringify(v)}</i>;', '<Say v={{ a: q.account }} />'],
    pO_jsxw: [
      "const Say = ({ v }: { v: object }) => <i>{JSON.stringify(v)}</i>;const wrap = (a: import('./graphql').Account) => ({ a });",
      '<Say v={wrap(q.account)} />',
    ],
    pR_lit: ['const say = (x: Record<string, unknown>) => JSON.stringify(x);', '{say({ a: q.account })}'],
    pR_const: [
      'const say = (x: Record<string, unknown>) => JSON.stringify(x);',
      '{(() => { const w = { a: q.account }; return say(w); })()}',
    ],
    pR_wrap: [
      "const say = (x: Record<string, unknown>) => JSON.stringify(x);const wrap = (a: import('./graphql').Account) => ({ a });",
      '{say(wrap(q.account))}',
    ],
    pR_list: [
      "const say = (x: Record<string, unknown>) => JSON.stringify(x);const wrap = (a: import('./graphql').Account) => ({ a });",
      '{say({ l: q.accounts.map(wrap) })}',
    ],
    pR_jsx: [
      'const Say = ({ v }: { v: Record<string, unknown> }) => <i>{JSON.stringify(v)}</i>;',
      '<Say v={{ a: q.account }} />',
    ],
    pR_jsxw: [
      "const Say = ({ v }: { v: Record<string, unknown> }) => <i>{JSON.stringify(v)}</i>;const wrap = (a: import('./graphql').Account) => ({ a });",
      '<Say v={wrap(q.account)} />',
    ],
    fnT: ['const say = <T,>(f: () => T) => JSON.stringify(f());', '{say(() => q.account)}'],
    genHold: ['const say = <T,>(x: T) => JSON.stringify(x);', '{say({ a: q.account })}'],
    genWrap: [
      "const wrap = (a: import('./graphql').Account) => ({ a }); const say = <T,>(x: T) => JSON.stringify(x);",
      '{say(wrap(q.account))}',
    ],
    genRow: ['const say = <T extends object,>(x: { rows: T[] }) => JSON.stringify(x);', '{say({ rows: q.accounts })}'],
    zod: [
      "const post = (body: unknown) => fetch('/x', { method: 'POST', body: JSON.stringify(body) });",
      '{(() => { void post({ account: q.account }); return 1; })()}',
    ],
    genArr: [
      "const f = <T,>(x: T[]) => JSON.stringify(x);const wrap = (a: import('./graphql').Account) => ({ a });",
      '{f(q.accounts.map(wrap))}',
    ],
  },
  TACTIQL1352: {
    CT_d: ['', '<L.CT row={q.account} />'],
    CT_l: ['', '<L.CT rows={q.accounts} />'],
    CT_o: ['', '<L.CT row={{ a: q.account }} />'],
    CT_s: ['', '<L.CT {...q.account} />'],
    CT_r: ['', '<L.CT render={() => q.account} />'],
    Fn_d: ['', '<L.Fn row={q.account} />'],
    Fn_l: ['', '<L.Fn rows={q.accounts} />'],
    Fn_o: ['', '<L.Fn row={{ a: q.account }} />'],
    Fn_s: ['', '<L.Fn {...q.account} />'],
    Fn_r: ['', '<L.Fn render={() => q.account} />'],
    Cls_d: ['', '<L.Cls row={q.account} />'],
    Cls_l: ['', '<L.Cls rows={q.accounts} />'],
    Cls_o: ['', '<L.Cls row={{ a: q.account }} />'],
    Cls_s: ['', '<L.Cls {...q.account} />'],
    Cls_r: ['', '<L.Cls render={() => q.account} />'],
    FC_d: ['', '<L.FC row={q.account} />'],
    FC_l: ['', '<L.FC rows={q.accounts} />'],
    FC_o: ['', '<L.FC row={{ a: q.account }} />'],
    FC_s: ['', '<L.FC {...q.account} />'],
    FC_r: ['', '<L.FC render={() => q.account} />'],
    FR_d: ['', '<L.FR row={q.account} />'],
    FR_l: ['', '<L.FR rows={q.accounts} />'],
    FR_o: ['', '<L.FR row={{ a: q.account }} />'],
    FR_s: ['', '<L.FR {...q.account} />'],
    FR_r: ['', '<L.FR render={() => q.account} />'],
    Memo_d: ['', '<L.Memo row={q.account} />'],
    Memo_l: ['', '<L.Memo rows={q.accounts} />'],
    Memo_o: ['', '<L.Memo row={{ a: q.account }} />'],
    Memo_s: ['', '<L.Memo {...q.account} />'],
    Memo_r: ['', '<L.Memo render={() => q.account} />'],
    Lazy_d: ['', '<L.Lazy row={q.account} />'],
    Lazy_l: ['', '<L.Lazy rows={q.accounts} />'],
    Lazy_o: ['', '<L.Lazy row={{ a: q.account }} />'],
    Lazy_s: ['', '<L.Lazy {...q.account} />'],
    Lazy_r: ['', '<L.Lazy render={() => q.account} />'],
    loose_d: ['', '<L.Loose row={q.account} />'],
    loose_o: ['', '<L.Loose opts={{ a: q.account }} />'],
    un: ['', '<L.Un render={() => q.account} />'],
    call_r: ['', '{String(L.call(() => q.account))}'],
    callO_r: ['', '{String(L.callO({ fn: () => q.account }))}'],
    callO_m: ['', '{String(L.callO({ fn() { return q.account; } }))}'],
    call_list: ['', '{String(L.call(() => q.accounts))}'],
    call_obj: ['', '{String(L.call(() => ({ a: q.account })))}'],
    call_const: ['', '{(() => { const get = () => q.account; return String(L.call(get)); })()}'],
    call_async: ['', '{String(L.call(async () => q.account))}'],
    call_named: [
      'const useGet = () => { const q = startQuery(); return () => q.account; };',
      '{String(L.call(useGet()))}',
    ],
    child: ['', '<L.CT>{() => q.account}</L.CT>'],
    nested: ['', '<L.CT opts={{ get: () => q.account }} />'],
    paramC: [
      "const Show = ({ C, a }: { C: React.ComponentType<any>; a: import('./graphql').Account }) => <C row={a} />;",
      '<Show C={L.CT} a={q.account} />',
    ],
    callU_r: ['', '{String(L.callU({ fn: () => q.account }))}'],
    callU_deep: ['', '{String(L.callU({ opts: { fn: () => q.account } }))}'],
    call_arr: ['', '{String(L.call([() => q.account]))}'],
    track: [
      'const track = (event: string, props: Record<string, unknown>) => { console.info(event); L.call(props); };',
      "{(() => { track('x', { account: q.account }); return 1; })()}",
    ],
    trackMeth: [
      'class T { track(event: string, props?: Record<string, unknown>) { L.call({ event, ...props }); } } const t = new T();',
      "{(() => { t.track('x', { account: q.account }); return 1; })()}",
    ],
    genOut: ['const f = <T,>(x: T) => { L.call(x); return x; };', '{f({ a: q.account }).a.name}'],
    lib_wrap: [
      "const wrap = (a: import('./graphql').Account) => ({ kind: 'x', a });",
      '{String(L.call(wrap(q.account)))}',
    ],
    lib_const: ['', '{(() => { const w = { a: q.account }; return String(L.call(w)); })()}'],
  },
  TACTIQL1160: {
    ctxAny: [
      'const Ctx = React.createContext<any>(null); const R = () => <i>{React.useContext(Ctx)?.imageUrl}</i>;',
      '<Ctx.Provider value={q.account}><R /></Ctx.Provider>',
    ],
    memoAnyOwn: ['const Own = React.memo((p: any) => <i>{p.row.imageUrl}</i>);', '<Own row={q.account} />'],
    pN_lit: ['const say = (x: any) => JSON.stringify(x);', '{say({ a: q.account })}'],
    pN_const: [
      'const say = (x: any) => JSON.stringify(x);',
      '{(() => { const w = { a: q.account }; return say(w); })()}',
    ],
    pN_wrap: [
      "const say = (x: any) => JSON.stringify(x);const wrap = (a: import('./graphql').Account) => ({ a });",
      '{say(wrap(q.account))}',
    ],
    pN_list: [
      "const say = (x: readonly any[]) => JSON.stringify(x);const wrap = (a: import('./graphql').Account) => ({ a });",
      '{say(q.accounts.map(wrap))}',
    ],
    pN_jsx: ['const Say = ({ v }: { v: any }) => <i>{JSON.stringify(v)}</i>;', '<Say v={{ a: q.account }} />'],
    pN_jsxw: [
      "const Say = ({ v }: { v: any }) => <i>{JSON.stringify(v)}</i>;const wrap = (a: import('./graphql').Account) => ({ a });",
      '<Say v={wrap(q.account)} />',
    ],
    pN_cast: [
      "const say = (x: any) => String((x as any).a.imageUrl);const wrap = (a: import('./graphql').Account) => ({ a });",
      '{say(wrap(q.account))}',
    ],
  },
  TACTIQL1056: {
    fnU: ['const say = (f: () => unknown) => JSON.stringify(f());', '{say(() => q.account)}'],
    fnO: ['const say = (f: () => object) => JSON.stringify(f());', '{say(() => q.account)}'],
    fnObj: ['const say = (o: { get: () => unknown }) => JSON.stringify(o.get());', '{say({ get: () => q.account })}'],
    fnHold: ['const say = (f: () => unknown) => JSON.stringify(f());', '{say(() => ({ a: q.account }))}'],
    fnJsx: [
      'const Say = ({ get }: { get: () => unknown }) => <i>{JSON.stringify(get())}</i>;',
      '<Say get={() => q.account} />',
    ],
    fnCast: ['const say = (f: () => unknown) => String((f() as any).imageUrl);', '{say(() => q.account)}'],
  },
};

/** The query asks for the field the code names. */
const ASKED: Record<string, Form> = {
  known: ['', '<L.Known row={q.account} />'],
  knownC: ['', '<L.KnownC row={q.account} />'],
  own: [
    'const Own = L.hoc(({ row }: { row: { id: string; imageUrl?: string | null } }) => <i>{row.imageUrl}</i>);',
    '<Own row={q.account} />',
  ],
  memo: [
    "const Own = React.memo(({ row }: { row: import('./graphql').Account }) => <i>{row.imageUrl}</i>);",
    '<Own row={q.account} />',
  ],
  ownWrapAny: [
    "const Own = L.wrapAny(({ row }: { row: import('./graphql').Account }) => <i>{row.imageUrl}</i>);",
    '<Own row={q.account} />',
  ],
  ctx: [
    "const Ctx = React.createContext<import('./graphql').Account | null>(null); const R = () => <i>{React.useContext(Ctx)?.imageUrl}</i>;",
    '<Ctx.Provider value={q.account}><R /></Ctx.Provider>',
  ],
  pU_cast: [
    "const say = (x: unknown) => String((x as any).a.imageUrl);const wrap = (a: import('./graphql').Account) => ({ a });",
    '{say(wrap(q.account))}',
  ],
  pO_cast: [
    "const say = (x: object) => String((x as any).a.imageUrl);const wrap = (a: import('./graphql').Account) => ({ a });",
    '{say(wrap(q.account))}',
  ],
  pR_cast: [
    "const say = (x: Record<string, unknown>) => String((x as any).a.imageUrl);const wrap = (a: import('./graphql').Account) => ({ a });",
    '{say(wrap(q.account))}',
  ],
  genId: ['const id = <T,>(x: T) => x;', '{id({ a: q.account }).a.imageUrl}'],
};

/** No error, and nothing more in the query. */
const FINE: Record<string, Form> = {
  Fn_ok: ['', '<L.Fn name={q.account.name} on={() => { console.log(q.account.id); }} el={<i>{q.account.name}</i>} />'],
  Cls_ok: [
    '',
    '<L.Cls name={q.account.name} on={() => { console.log(q.account.id); }} el={<i>{q.account.name}</i>} />',
  ],
  FC_ok: ['', '<L.FC name={q.account.name} on={() => { console.log(q.account.id); }} el={<i>{q.account.name}</i>} />'],
  FR_ok: ['', '<L.FR name={q.account.name} on={() => { console.log(q.account.id); }} el={<i>{q.account.name}</i>} />'],
  Memo_ok: [
    '',
    '<L.Memo name={q.account.name} on={() => { console.log(q.account.id); }} el={<i>{q.account.name}</i>} />',
  ],
  Lazy_ok: [
    '',
    '<L.Lazy name={q.account.name} on={() => { console.log(q.account.id); }} el={<i>{q.account.name}</i>} />',
  ],
  elem: ['', '<L.Btn onPress={() => <i>{q.account.name}</i>} />'],
  press: ['', '<L.Btn onPress={() => { console.log(q.account.id); }} />'],
  str: ['', '{String(L.call(() => q.account.name))}'],
  plain: ['', '{String(L.call(() => ({ n: q.account.name })))}'],
  mut: [
    "import { startMutation } from './graphql';",
    '{(() => { const rename = startMutation((m, id: string) => m.rename({ id, name: "x" })); return <L.Btn onPress={() => rename("1")} />; })()}',
  ],
  mutA: [
    "import { startMutation } from './graphql';",
    '{(() => { const rename = startMutation((m, id: string) => m.rename({ id, name: "x" })); return <L.Btn onPress={async () => { await rename("1"); }} />; })()}',
  ],
  mutRef: [
    "import { startMutation } from './graphql';",
    '{(() => { const rename = startMutation((m, id: string) => m.rename({ id, name: "x" })); return <L.Btn onPress={rename} />; })()}',
  ],
  setSt: [
    '',
    '{(() => { const [a, set] = React.useState<import("./graphql").Account | null>(null); return <L.Btn onPress={() => set(q.account)}>{a?.name}</L.Btn>; })()}',
  ],
  frag: [
    '',
    '<React.Suspense fallback={q.account.name}><React.Fragment key={q.account.id}>{q.account.name}</React.Fragment></React.Suspense>',
  ],
  json_plain: [
    "const wrap = (a: import('./graphql').Account) => ({ kind: 'x', n: a.name });",
    '{JSON.stringify(wrap(q.account))}',
  ],
  json_pick: [
    'const wrap = (a: { id: string; name?: string | null }) => ({ a });',
    '{JSON.stringify(wrap(q.account))}',
  ],
  pU_okp: ['const say = (x: unknown) => JSON.stringify(x);', '{say({ n: q.account.name })}'],
  pU_same: [
    "const say = (x: unknown, y: unknown) => x === y;const wrap = (a: import('./graphql').Account) => ({ a });",
    '{String(say(wrap(q.account), null as never))}',
  ],
  pO_okp: ['const say = (x: object) => JSON.stringify(x);', '{say({ n: q.account.name })}'],
  pO_same: [
    "const say = (x: object, y: object) => x === y;const wrap = (a: import('./graphql').Account) => ({ a });",
    '{String(say(wrap(q.account), null as never))}',
  ],
  pN_okp: ['const say = (x: any) => JSON.stringify(x);', '{say({ n: q.account.name })}'],
  pR_okp: ['const say = (x: Record<string, unknown>) => JSON.stringify(x);', '{say({ n: q.account.name })}'],
  pR_same: [
    "const say = (x: Record<string, unknown>, y: Record<string, unknown>) => x === y;const wrap = (a: import('./graphql').Account) => ({ a });",
    '{String(say(wrap(q.account), null as never))}',
  ],
  mutAw: [
    "import { startMutation } from './graphql';",
    '{(() => { const rename = startMutation((m, id: string) => m.rename({ id, name: "x" })); return <L.Btn onPress={async () => await rename("1")} />; })()}',
  ],
  fnOkStr: ['const say = (f: () => unknown) => JSON.stringify(f());', '{say(() => q.account.name)}'],
  trackOk: [
    'const track = (event: string, props: Record<string, unknown>) => { console.info(event); L.call(props); };',
    "{(() => { track('x', { id: q.account.id }); return 1; })()}",
  ],
  trackLog: [
    'const track = (event: string, props: Record<string, unknown>) => { console.info(event, props); };',
    "{(() => { track('x', { account: q.account }); return 1; })()}",
  ],
  ref: ['', '{(() => { const r = React.useRef<unknown>(null); r.current = { a: q.account }; return 1; })()}'],
  eq: ['const same = (a: unknown, b: unknown) => Object.is(a, b);', '{String(same({ a: q.account }, null))}'],
  deps: [
    '',
    '{(() => { const o = { a: q.account }; React.useEffect(() => { document.title = String(o.a.name); }, [o]); return 1; })()}',
  ],
  genKey: ['const same = <T,>(x: T, y: T) => x === y;', '{String(same({ a: q.account }, { a: q.account }))}'],
};

const CODES = Object.entries(SAID).flatMap(([code, forms]) => Object.keys(forms).map((name) => [name, code] as const));

describe.each<BackendName>(['typescript', 'tsrs'])(
  'data given to code whose type says nothing of it, on %s',
  (backend) => {
    let result: CheckResult;
    beforeAll(async () => {
      const forms = Object.assign({}, ...Object.values(SAID), ASKED, FINE) as Record<string, Form>;
      const modules = Object.fromEntries(
        Object.entries(forms).map(([name, [declared, rendered]]) => [
          `${name}.tsx`,
          `import * as React from 'react';
import { startQuery } from './graphql';
import * as L from 'anylib';
void [React, L];
${declared}
export function G() { const q = startQuery(); return <b>${rendered}</b>; }
`,
        ]),
      );
      result = await checkProject(SDL, { ...LIBRARY, ...modules }, backend);
    }, compileLimit(8));
    const errors = (name: string) =>
      result.diagnostics.filter((each) => each.severity === 'error' && each.file.endsWith(`/${name}.tsx`));
    const document = (name: string) =>
      result.operations.find((each) => each.name.toLowerCase() === `${name.toLowerCase()}_gquery`)!.document;

    it.each(CODES)('%s is %s, once', (name, code) => {
      expect(errors(name).map((each) => each.code)).toEqual([code]);
    });

    it.each(Object.keys(ASKED))('%s asks for the field', (name) => {
      expect(errors(name).map((each) => each.message)).toEqual([]);
      expect(document(name)).toContain('imageUrl');
    });

    it.each(Object.keys(FINE))('%s is fine and asks for nothing more', (name) => {
      expect(errors(name).map((each) => each.message)).toEqual([]);
      expect(document(name)).not.toContain('imageUrl');
    });

    it('names the member that holds the data in the fix', () => {
      expect(errors('json_const')[0]!.message).toContain('JSON.stringify({ a: { <field>: w.a.<field> } })');
      expect(errors('json_arr')[0]!.message).toContain('.map((each) => ({ a: { <field>: each.a.<field> } }))');
      expect(errors('pU_wrap')[0]!.message).toContain(
        'holds Account data in "a" handed to "say" in its parameter "x", typed unknown',
      );
    });
  },
);
