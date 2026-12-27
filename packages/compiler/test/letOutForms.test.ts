/**
 * Every way we know for data at a place typed by some of its fields (`account: { slug?, name? }`) to be read of another
 * field without its type naming one: through a value typed any, a wider type, a cast key, a class, a list, a hook. Each
 * is a module of its own whose `image` reads `imageUrl`: the query asks for it, or an error says where it is lost, and
 * never neither. The last table reads nothing more, and must stay as it is.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { account: Account! }
type Account { id: ID! slug: String name: String imageUrl: String }
`;
const HEAD = `import * as React from 'react';
import { startQuery } from './graphql';
type Known = { slug?: string | null; name?: string | null };
type Pictured = { slug?: string | null; imageUrl?: string | null };
`;
const TAIL = `
function Pic({ account }: { account: Known }) { return <i>{account.name}{image(account)}</i>; }
export function G() { return <Pic account={startQuery().account} />; }
`;

/** The query asks for the field. */
const ASKED: Record<string, string> = {
  byIndexCast: `function image(account: Known) { const rows = []; rows[0] = account; return (rows[0] as Pictured).imageUrl; }`,
  byIndexAny: `function image(account: Known) { const rows = []; rows[0] = account; return (rows[0] as any).imageUrl; }`,
  byLengthCast: `function image(account: Known) { const rows = []; rows[rows.length] = account; return (rows as Pictured[]).map((r) => r.imageUrl); }`,
  letInCallback: `function image(account: Known) { let one = null; [account].forEach((a) => { one = a; }); return (one as unknown as Pictured)?.imageUrl; }`,
  letInCallbackAny: `function image(account: Known) { let one; [account].forEach((a) => { one = a; }); return (one as any)?.imageUrl; }`,
  pushed: `function image(account: Known) { const all = []; all.push(account); return (all as any)[0].imageUrl; }`,
  pushed2: `function image(account: Known) { const all = []; all.push(account); return (all[0] as Pictured).imageUrl; }`,
  let: `function image(account: Known) { let one; one = account; return (one as any).imageUrl; }`,
  control: `function image(account: Known) { let w: Pictured | undefined; w = account; return w.imageUrl; }`,
  nullish: `function image(account: Known) { let w: Pictured | undefined; w ??= account; return w.imageUrl; }`,
  or: `function image(account: Known) { let w: Pictured | undefined; w ||= account; return w.imageUrl; }`,
  field: `function image(account: Known) { class H { w: Pictured = account; } return new H().w.imageUrl; }`,
  param: `function image(account: Known) { return ((w: Pictured = account) => w.imageUrl)(); }`,
  yield: `function* wides(account: Known): Generator<Pictured> { yield account; }
function image(account: Known) { for (const w of wides(account)) return w.imageUrl; return ''; }`,
  satisfies: `function image(account: Known) { return [account].map((w: Pictured) => w.imageUrl)[0]; }`,
  binding: `function image(account: Known) { const { imageUrl }: Pictured = account; return imageUrl; }`,
  anyControl: `function image(account: Known) { return (account as any).imageUrl; }`,
  madeConst: `function image(account: Known) { const box = { account }; return (box as any).account.imageUrl; }`,
  madeRec: `function image(account: Known) { const box = { account }; return (box as Record<string, any>).account.imageUrl; }`,
  madeInline: `function image(account: Known) { return ({ account } as any).account.imageUrl; }`,
  deep: `type A = { a: { b: { c: Known } } };
const read = (x: A) => (x as any).a.b.c.imageUrl;
function image(account: Known) { return read({ a: { b: { c: account } } }); }`,
  deep2: `type A = { a: { b: Known } };
const read = (x: A) => (x as any).a.b.imageUrl;
function image(account: Known) { return read({ a: { b: account } }); }`,
  rows: `const read = (x: Known[][]) => (x as any)[0][0].imageUrl;
function image(account: Known) { return read([[account]]); }`,
  row: `const read = (x: Known[]) => (x as any)[0].imageUrl;
function image(account: Known) { return read([account]); }`,
  keyInline: `function image(account: Known) { return account['imageUrl' as keyof Known]; }`,
  anyNullish: `function image(account: Known) { let w: any; w ??= account; return w.imageUrl; }`,
  anyProp: `function image(account: Known) { const box: { w?: any } = { w: account }; return box.w.imageUrl; }`,
  cbAny: `const show = (a: any) => a.imageUrl;
function image(account: Known) { return [account].map(show)[0]; }`,
  cbAnyInline: `function image(account: Known) { return [account].map((a: any) => a.imageUrl)[0]; }`,
  destruct: `function image(account: Known) { let w: Pictured; ({ w } = { w: account }); return w.imageUrl; }`,
  destructList: `function image(account: Known) { let w: Pictured; [w] = [account]; return w.imageUrl; }`,
  forOf: `function image(account: Known) { let w: Pictured = {}; for (w of [account]) { console.log(1); } return w.imageUrl; }`,
  forOfAny: `function image(account: Known) { let w: any; for (w of [account]) { return w.imageUrl; } return null; }`,
  getter: `function image(account: Known) { const box: { readonly w: Pictured } = { get w() { return account; } }; return box.w.imageUrl; }`,
  double: `function image(account: Known) { return (account as any as Pictured).imageUrl; }`,
  doubleUnknown: `function image(account: Known) { const w = account as unknown as Pictured; return w.imageUrl; }`,
  child: `function Slot(p: { children: Pictured }) { return <b>{p.children.imageUrl}</b>; }
function image(account: Known) { return <Slot>{account}</Slot>; }`,
  childFn: `function Slot(p: { of: Known; children: (w: Known) => React.ReactNode }) { return <b>{p.children(p.of)}</b>; }
function image(account: Known) { return <Slot of={account}>{(w: Pictured) => w.imageUrl}</Slot>; }`,
  tag: `const tag = (_: TemplateStringsArray, w: Pictured) => w.imageUrl;
function image(account: Known) { return tag\`\${account}\`; }`,
  ctor: `class H { constructor(private readonly w: Pictured) {} url() { return this.w.imageUrl; } }
function image(account: Known) { return new H(account).url(); }`,
  ctorSelf: `class H { constructor(private readonly w: Known) {} url() { const p: Pictured = this.w; return p.imageUrl; } }
function image(account: Known) { return new H(account).url(); }`,
  listAny: `function image(account: Known) { const rows: any[] = [account]; return rows[0].imageUrl; }`,
  recordAny: `function image(account: Known) { const m: Record<string, any> = { a: account }; return m.a.imageUrl; }`,
  tupleAny: `function image(account: Known) { const t: [number, any] = [1, account]; return t[1].imageUrl; }`,
  condAny: `function image(account: Known) { const w: any = account.slug ? account : null; return w?.imageUrl; }`,
  extendsAny: `interface Loose { [k: string]: any }
function image(account: Known) { const w = account as Loose; return w.imageUrl; }`,
  childAny: `function Slot(p: { children: any }) { return <b>{p.children.imageUrl}</b>; }
function image(account: Known) { return <Slot>{account}</Slot>; }`,
  renderAny: `function Slot(p: { of: Known; render: (w: Known) => React.ReactNode }) { return <b>{p.render(p.of)}</b>; }
function image(account: Known) { return <Slot of={account} render={(w: any) => w.imageUrl} />; }`,
  rowsAny: `const first = (rows: any[]) => rows[0].imageUrl;
const run = (rows: Known[], f: (rows: Known[]) => string) => f(rows);
function image(account: Known) { return run([account], first); }`,
  boxAny: `const pick = (o: { a: any }) => o.a.imageUrl;
function image(account: Known) { return [{ a: account }].map(pick)[0]; }`,
  classArrow: `class H { constructor(private readonly w: Known) {} url = () => { const p: Pictured = this.w; return p.imageUrl; }; }
function image(account: Known) { return new H(account).url(); }`,
  classGet: `class H { constructor(private readonly w: Known) {} get url() { const p: Pictured = this.w; return p.imageUrl; } }
function image(account: Known) { return new H(account).url; }`,
  classBody: `class H { p: Pictured; constructor(w: Known) { this.p = w; } url() { return this.p.imageUrl; } }
function image(account: Known) { return new H(account).url(); }`,
  thenAny: `function image(account: Known) { void Promise.resolve(account).then((w: any) => console.log(w.imageUrl)); return ''; }`,
  sortAny: `function image(account: Known) { return [account, account].sort((a: any, b: any) => a.imageUrl.localeCompare(b.imageUrl)).length; }`,
  nestedAny: `function image(account: Known) { return Object.values({ a: account }).map((a: any) => a.imageUrl)[0]; }`,
  childAny2: `function Slot(p: { children: any }) { return <b>{p.children.imageUrl}</b>; }
function image(account: Known) { return <Slot>{account}</Slot>; }`,
  attrAny: `function Slot(p: { of: any }) { return <b>{p.of.imageUrl}</b>; }
function image(account: Known) { return <Slot of={account} />; }`,
};

/** An error says that the field, or some field, is lost. */
const SAID: Record<string, readonly [string, string]> = {
  byIndexAnyList: [
    'TACTIQL1007',
    `function image(account: Known) { const rows: any[] = []; rows[0] = account; return rows[0].imageUrl; }`,
  ],
  grownInCallback: [
    'TACTIQL1007',
    `function image(account: Known) { const rows = []; [account].forEach((a) => { rows.push(a); }); return rows.map((r) => (r as any).imageUrl); }`,
  ],
  // Keys listed of another object, or changed on the way: not the fields the account has.
  keysOfOther: [
    'TACTIQL1013',
    `function image(account: Known) { return Object.keys({ imageUrl: 1 }).map((k) => account[k as keyof Known]).join(); }`,
  ],
  keysOfOtherList: [
    'TACTIQL1013',
    `function image(account: Known) { return (Object.keys({ imageUrl: 1 }) as (keyof Known)[]).map((k) => account[k]).join(); }`,
  ],
  keysOfRecord: [
    'TACTIQL1013',
    `const LABELS: Record<string, string> = { imageUrl: 'Image' };
function image(account: Known) { return (Object.keys(LABELS) as (keyof Known)[]).map((k) => account[k]).join(); }`,
  ],
  keysOfTyped: [
    'TACTIQL1013',
    `const listed = (one: Known, two: Known) => Object.keys(one).map((k) => two[k as keyof Known]).join();
function image(account: Known) { return listed({ slug: 'a', imageUrl: 'b' } as Known, account); }`,
  ],
  keysConcat: [
    'TACTIQL1013',
    `function image(account: Known) { return Object.keys(account).concat('imageUrl').map((k) => account[k as keyof Known]).join(); }`,
  ],
  keysPushed: [
    'TACTIQL1013',
    `function image(account: Known) { const keys = Object.keys(account); keys.push('imageUrl'); return keys.map((k) => account[k as keyof Known]).join(); }`,
  ],
  keyAssigned: [
    'TACTIQL1013',
    `function image(account: Known) { let out = ''; for (let k of Object.keys(account)) { k = 'imageUrl'; out += account[k as keyof Known]; } return out; }`,
  ],
  keyChanged: [
    'TACTIQL1013',
    `function image(account: Known) { return Object.keys(account).map((k) => account[(k + 'Url') as keyof Known]).join(); }`,
  ],
  pushedAny: [
    'TACTIQL1007',
    `const other: any = {};
function image(account: Known) { const all = []; all.push(other); all.push(account); return all[1].imageUrl; }`,
  ],
  pushedOut: [
    'TACTIQL1007',
    `const list = (account: Known): any[] => { const all = []; all.push(account); return all; };
function image(account: Known) { return list(account)[0].imageUrl; }`,
  ],
  // Props that extend an element's have hundreds of members: those of the project are looked at.
  elementProps: [
    'TACTIQL1007',
    `const read = (props: { account?: any }) => props.account.imageUrl;
function Box(props: React.ComponentProps<'div'> & { account?: Known }) { return <div>{read(props)}</div>; }
function image(account: Known) { return <Box account={account} title="a" />; }`,
  ],
  keyConst: [
    'TACTIQL1013',
    `function image(account: Known) { const key = 'imageUrl' as keyof Known; return account[key]; }`,
  ],
  keyFn: [
    'TACTIQL1007',
    `const get = (a: Known, k: keyof Known) => a[k];
function image(account: Known) { return get(account, 'imageUrl' as keyof Known); }`,
  ],
  anyField: [
    'TACTIQL1007',
    `function image(account: Known) { class H { w: any = account; } return new H().w.imageUrl; }`,
  ],
  anyParam: ['TACTIQL1007', `function image(account: Known) { return ((w: any = account) => w.imageUrl)(); }`],
  anyMember: [
    'TACTIQL1007',
    `function image(account: Known) { const box: { w?: any } = {}; box.w = account; return box.w.imageUrl; }`,
  ],
  anyReturn: [
    'TACTIQL1007',
    `const loose = (account: Known): any => account;
function image(account: Known) { return loose(account).imageUrl; }`,
  ],
  anyReturnProp: [
    'TACTIQL1007',
    `const loose = (account: Known): { a: any } => ({ a: account });
function image(account: Known) { return loose(account).a.imageUrl; }`,
  ],
  getterAny: [
    'TACTIQL1007',
    `function image(account: Known) { const box = { get w(): any { return account; } }; return box.w.imageUrl; }`,
  ],
  methodAny: [
    'TACTIQL1007',
    `function image(account: Known) { const box = { w(): any { return account; } }; return box.w().imageUrl; }`,
  ],
  tagAny: [
    'TACTIQL1007',
    `const tag = (_: TemplateStringsArray, w: any) => w.imageUrl;
function image(account: Known) { return tag\`\${account}\`; }`,
  ],
  throw: [
    'TACTIQL1007',
    `function image(account: Known) { try { throw account; } catch (e) { return (e as Pictured).imageUrl; } }`,
  ],
  ctorAny: [
    'TACTIQL1007',
    `class H { constructor(private readonly w: any) {} url() { return this.w.imageUrl; } }
function image(account: Known) { return new H(account).url(); }`,
  ],
  static: [
    'TACTIQL1007',
    `class H { static w: any; }
function image(account: Known) { H.w = account; return H.w.imageUrl; }`,
  ],
  pushAny: [
    'TACTIQL1007',
    `function image(account: Known) { const rows: any[] = []; rows.push(account); return rows[0].imageUrl; }`,
  ],
  mapAny: [
    'TACTIQL1007',
    `function image(account: Known) { const m = new Map<string, any>([['a', account]]); return m.get('a').imageUrl; }`,
  ],
  mapSetAny: [
    'TACTIQL1007',
    `function image(account: Known) { const m = new Map<string, any>(); m.set('a', account); return m.get('a').imageUrl; }`,
  ],
  stateAny: [
    'TACTIQL1007',
    `function useImage(account: Known) { const [w] = React.useState<any>(account); return w.imageUrl; }
const image = useImage;`,
  ],
  refAny: [
    'TACTIQL1007',
    `function useImage(account: Known) { const w = React.useRef<any>(account); return w.current.imageUrl; }
const image = useImage;`,
  ],
  promiseAny: [
    'TACTIQL1007',
    `const load = async (account: Known): Promise<any> => account;
function image(account: Known) { load(account).then((w) => console.log(w.imageUrl)); return ''; }`,
  ],
  spreadAny: ['TACTIQL1007', `function image(account: Known) { const w: any = { ...account }; return w.imageUrl; }`],
  assignAny: [
    'TACTIQL1007',
    `function image(account: Known) { const w = Object.assign({} as any, account); return w.imageUrl; }`,
  ],
  keyLet: [
    'TACTIQL1013',
    `function image(account: Known) { let key = 'slug' as keyof Known; key = 'imageUrl' as keyof Known; return account[key]; }`,
  ],
  keyList: [
    'TACTIQL1013',
    `function image(account: Known) { return (['imageUrl'] as (keyof Known)[]).map((k) => account[k])[0]; }`,
  ],
  keyListConst: [
    'TACTIQL1013',
    `const KEYS = ['imageUrl'] as unknown as (keyof Known)[];
function image(account: Known) { return KEYS.map((k) => account[k])[0]; }`,
  ],
  keyParam: [
    'TACTIQL1013',
    `const get = (account: Known, name: string) => account[name as keyof Known];
function image(account: Known) { return get(account, 'imageUrl'); }`,
  ],
  keyDestr: [
    'TACTIQL1013',
    `function image(account: Known) { const key = 'imageUrl' as keyof Known; const { [key]: v } = account; return v; }`,
  ],
  outside: [
    'TACTIQL1007',
    `let held: any;
function image(account: Known) { held = account; return ''; }
export function Later() { return <i>{held.imageUrl}</i>; }`,
  ],
  reduceAny: [
    'TACTIQL1007',
    `function image(account: Known) { return [account].reduce((o: any, a) => ({ ...o, a }), {}).a.imageUrl; }`,
  ],
  destrAny: [
    'TACTIQL1007',
    `function image(account: Known) { return [account].map(({ imageUrl }: any) => imageUrl)[0]; }`,
  ],
  spreadList: [
    'TACTIQL1007',
    `function image(account: Known) { const rows: any[] = []; const all = [...rows, account]; return all[0].imageUrl; }`,
  ],
  setAny: [
    'TACTIQL1007',
    `function image(account: Known) { const s = new Set<any>([account]); return [...s][0].imageUrl; }`,
  ],
  classAnyField: [
    'TACTIQL1007',
    `class H { p: any; constructor(w: Known) { this.p = w; } url() { return this.p.imageUrl; } }
function image(account: Known) { return new H(account).url(); }`,
  ],
  keysFor: [
    'TACTIQL1013',
    `const KEYS = ['imageUrl'] as unknown as (keyof Known)[];
function image(account: Known) { for (const k of KEYS) return account[k]; return null; }`,
  ],
  keysEach: [
    'TACTIQL1013',
    `function image(account: Known) { let out: unknown; (['imageUrl'] as (keyof Known)[]).forEach((k) => { out = account[k]; }); return out as string; }`,
  ],
  memo: [
    'TACTIQL1007',
    `function useImage(account: Known) { const w = React.useMemo<any>(() => account, [account]); return w.imageUrl; }
const image = useImage;`,
  ],
  callbackAny: [
    'TACTIQL1007',
    `function useImage(account: Known) { const f = React.useCallback((a: any) => a.imageUrl, []); return f(account); }
const image = useImage;`,
  ],
  entriesAny: [
    'TACTIQL1007',
    `function image(account: Known) { return Object.entries({ a: account }).map(([, a]: [string, any]) => a.imageUrl)[0]; }`,
  ],
  memo2: [
    'TACTIQL1007',
    `function useImage(account: Known) { const w = React.useMemo<any>(() => account, [account]); return w.imageUrl; }
const image = useImage;`,
  ],
};

/** Nothing more is read: no field more, and no error. */
const NOTHING: Record<string, string> = {
  byIndex: `function image(account: Known) { const rows = []; rows[0] = account; return rows[0]?.slug; }`,
  byIndexConst: `function image(account: Known) { const rows = []; rows[0] = account; const one = rows[0]; return one?.slug; }`,
  byLength: `function image(account: Known) { const rows = []; rows[rows.length] = account; return rows.map((r) => r.slug); }`,
  letInCallbackKnown: `function image(account: Known) { let one = null; [account].forEach((a) => { one = a; }); return (one as unknown as Known)?.slug; }`,
  keysMapped: `function image(account: Known) { return Object.keys(account).map((k) => account[k as keyof Known]).join(); }`,
  keysFiltered: `function image(account: Known) { return Object.keys(account).filter((k) => k !== 'id').sort().map((k) => account[k as keyof Known]).join(); }`,
  keysConst: `function image(account: Known) { const keys = Object.keys(account); return keys.map((k) => account[k as keyof Known]).join(); }`,
  keysOf: `function image(account: Known) { let out = ''; for (const k of Object.keys(account)) out += account[k as keyof Known]; return out; }`,
  keysIn: `function image(account: Known) { let out = ''; for (const k in account) out += account[k as keyof Known]; return out; }`,
  keysOfLabels: `const LABELS = { slug: 'Slug', name: 'Name' };
function image(account: Known) { return Object.keys(LABELS).map((k) => account[k as keyof Known]).join(); }`,
  // A variable typed by what is put in it, and other everyday code.
  keyLetKnown: `function image(account: Known) { let key = 'slug' as keyof Known; if (account.name) key = 'name' as keyof Known; return account[key]; }`,
  pushedToo: `function image(account: Known) { const all = []; all.push(account); return all[0]!.slug; }`,
  pushedCopy: `function image(account: Known) { const all = []; for (const { slug, name } of [account]) all.push({ slug, name }); return all.map((a) => a.slug).join(); }`,
  pushedOutToo: `const list = (account: Known) => { const all = []; all.push(account); return all; };
function image(account: Known) { return list(account)[0]!.slug; }`,
  pushedJsx: `function Row(p: { rows: readonly Known[] }) { return <i>{p.rows[0]?.name}</i>; }
function image(account: Known) { const all = []; all.push(account); return <Row rows={all} />; }`,
  unshift: `function image(account: Known) { const all = []; all.push({ slug: 'a', name: 'b' }); all.unshift(account); return all.length; }`,
  letToo: `function image(account: Known) { let one; one = account; return one.slug; }`,
  letOut: `const pick = (account: Known, on: boolean) => { let one; if (on) one = account; else one = null; return one; };
function image(account: Known) { return pick(account, true)?.slug; }`,
  letNull: `const pick = (account: Known, on: boolean) => { let one = null; if (on) one = account; return one; };
function image(account: Known) { return pick(account, true)?.slug; }`,
  letFor: `function image(account: Known) { let one; for (one of [account]) console.log(one.slug); return ''; }`,
  letList: `const list = (account: Known) => { let all = []; all = [account]; return all; };
function image(account: Known) { return list(account)[0]!.slug; }`,
  letArrow: `function image(account: Known) { let one; one = account; const name = one.name; return <b title={name ?? ''}>{one.slug}</b>; }`,
  useMemo: `function useImage(account: Known) { return React.useMemo(() => { const all = []; all.push(account); return all; }, [account])[0]?.slug; }
const image = useImage;`,
  groups: `function image(account: Known) { const groups: Record<string, Known[]> = {}; (groups[account.slug ?? ''] ??= []).push(account); return Object.values(groups).flat()[0]?.slug; }`,
  reduceRec: `function image(account: Known) { return Object.values([account].reduce((acc, r) => { acc[r.slug ?? ''] = r; return acc; }, {} as Record<string, Known>))[0]?.name; }`,
  reduceSpread: `function image(account: Known) { return Object.values([account].reduce<Record<string, Known>>((acc, r) => ({ ...acc, [r.slug ?? '']: r }), {}))[0]?.name; }`,
  mapSet: `function image(account: Known) { const m = new Map<string, Known>(); m.set('a', account); return [...m.values()].map((v) => v.slug).join(); }`,
  stateToo: `function useImage(account: Known) { const [w, set] = React.useState<Known | null>(null); React.useEffect(() => set(account), [account]); return w?.slug; }
const image = useImage;`,
  stateFn: `function useImage(account: Known) { const [w] = React.useState(() => account); return w.slug; }
const image = useImage;`,
  refToo: `function useImage(account: Known) { const w = React.useRef<Known>(account); w.current = account; return w.current.slug; }
const image = useImage;`,
  refNull: `function useImage(account: Known) { const w = React.useRef<Known | null>(null); w.current = account; return w.current?.slug; }
const image = useImage;`,
  reducer: `function useImage(account: Known) { const [w] = React.useReducer((s: Known, a: Known) => a, account); return w.slug; }
const image = useImage;`,
  sort: `function image(account: Known) { return [...[account]].sort((a, b) => (a.slug ?? '').localeCompare(b.slug ?? ''))[0]?.name; }`,
  pushSpread: `function image(account: Known) { const all = []; for (const a of [account]) all.push({ ...a, extra: 1 }); return all.map((a) => a.slug).join(); }`,
  pushTern: `function image(account: Known) { const all = []; if (account.slug) all.push(account); else all.push(null); return all.map((a) => a?.slug).join(); }`,
  pushElements: `function image(account: Known) { const all: React.ReactNode[] = []; all.push(<b key="a">{account.slug}</b>); return all; }`,
  pushElementsOpen: `function image(account: Known) { const all = []; all.push(<b key="a">{account.slug}</b>); return all; }`,
  throwNew: `function image(account: Known) { if (!account.slug) throw new Error(account.name ?? ''); return account.slug; }`,
  rethrow: `function image(account: Known) { try { return account.slug; } catch (e) { throw e; } }`,
  context: `const C = React.createContext<{ account: Known } | null>(null);
function In() { return <b>{React.useContext(C)?.account.slug}</b>; }
function image(account: Known) { return <C.Provider value={{ account }}><In /></C.Provider>; }`,
  callback: `function useImage(account: Known) { const f = React.useCallback(() => account.slug, [account]); return f(); }
const image = useImage;`,
  objKeysFor: `function image(account: Known) { const out: Known = {}; for (const k of Object.keys(account) as (keyof Known)[]) out[k] = account[k]; return out.slug; }`,
  objKeysConst: `function image(account: Known) { const keys = Object.keys(account) as (keyof Known)[]; return keys.map((k) => account[k]).join(); }`,
  fields: `const FIELDS: (keyof Known)[] = ['slug', 'name'];
function image(account: Known) { return FIELDS.map((k) => account[k]).join(); }`,
  fieldsConst: `function image(account: Known) { return (['slug', 'name'] as const).map((k) => account[k]).join(); }`,
  fieldsCast: `const FIELDS = ['slug', 'name'] as (keyof Known)[];
function image(account: Known) { return FIELDS.map((k) => account[k]).join(); }`,
  keyCastKnown: `function image(account: Known) { const k = 'slug' as keyof Known; return account[k]; }`,
  assign: `function image(account: Known) { return Object.assign({}, account).slug; }`,
  clone: `function image(account: Known) { return structuredClone(account).slug; }`,
  rest: `function Row(p: Known) { return <i>{p.name}</i>; }
function image(account: Known) { const { slug, ...rest } = account; return <Row {...rest} slug={slug} />; }`,
  classComp: `class Card extends React.Component<{ account: Known }, { held: Known }> { state = { held: this.props.account }; render() { return <b>{this.state.held.slug}</b>; } }
function image(account: Known) { return <Card account={account} />; }`,
  classStore: `class Store { items: Known[] = []; add(a: Known) { this.items.push(a); return this; } first() { return this.items[0]?.slug; } }
function image(account: Known) { return new Store().add(account).first(); }`,
  classAnyFieldToo: `class Card { private cache: any = {}; constructor(private readonly w: Known) {} url() { this.cache.x = 1; return this.w.slug; } }
function image(account: Known) { return new Card(account).url(); }`,
  classErr: `class E extends Error { constructor(readonly at: Known) { super(at.name ?? ''); } }
function image(account: Known) { try { throw new E(account); } catch (e) { return e instanceof E ? e.at.slug : ''; } }`,
  childFnToo: `function Slot(p: { of: Known; children: (w: Known) => React.ReactNode }) { return <b>{p.children(p.of)}</b>; }
function image(account: Known) { return <Slot of={account}>{(w) => w.slug}</Slot>; }`,
  childAnyText: `function Slot(p: { children: any }) { return <b>{p.children}</b>; }
function image(account: Known) { return <Slot>{account.slug}</Slot>; }`,
  handlerAny: `function Button(p: { onPress: (...args: any[]) => any }) { return <button onClick={p.onPress} />; }
function image(account: Known) { return <Button onPress={() => account.slug} />; }`,
  handlerAnyData: `function Button(p: { onPress: () => any }) { return <button onClick={p.onPress} />; }
function image(account: Known) { return <Button onPress={() => account} />; }`,
  promiseThen: `function image(account: Known) { void Promise.resolve(account).then((a) => console.log(a.slug)); return ''; }`,
  getterTyped: `function image(account: Known) { const box = { get w(): Known { return account; } }; return box.w.slug; }`,
  letTyped: `function image(account: Known) { let one: Known | undefined; [account].forEach((a) => { one = a; }); return (one as Known | undefined)?.slug; }`,
  tern: `function image(account: Known) { const w: Known = account.slug ? account : { slug: 'a' }; return w.name; }`,
  jsonFields: `function image(account: Known) { return JSON.stringify({ slug: account.slug }); }`,
  depsAny: `declare function track(name: string, data?: any): void;
function image(account: Known) { track('a', { slug: account.slug }); return account.name; }`,
  logObj: `function image(account: Known) { console.log({ account }); console.warn('x', account); return account.slug; }`,
  weakSet: `function image(account: Known) { const seen = new WeakSet<object>(); seen.add(account); return seen.has(account) ? account.slug : ''; }`,
  setUnknown: `function image(account: Known) { const seen = new Set<unknown>(); seen.add(account); return seen.has(account) ? account.slug : ''; }`,
  inTest: `function image(account: Known) { return 'slug' in account ? account.slug : ''; }`,
  comma: `function run(...fns: ((a: Known) => void)[]) { return (a: Known) => fns.forEach((f) => f(a)); }
function image(account: Known) { run((a) => console.log(a.slug))(account); return ''; }`,
  tupleRows: `function image(account: Known) { const pairs: [string, Known][] = [['a', account]]; return pairs.map(([, a]) => a.slug).join(); }`,
  fromEntries: `function image(account: Known) { return Object.fromEntries([['a', account]] as const).a.slug; }`,
  log: `function image(account: Known) { console.log(account); return ''; }`,
  keys: `function image(account: Known) { return (Object.keys(account) as (keyof Known)[]).map((k) => account[k]).join(); }`,
  filter: `function image(account: Known) { return [account].filter((a: any) => a.slug).length; }`,
  push: `function image(account: Known) { const rows: Known[] = []; rows.push(account); return rows[0]!.slug; }`,
  state: `function useImage(account: Known) { const [w] = React.useState(account); return w.slug; }
const image = useImage;`,
  ref: `function useImage(account: Known) { const w = React.useRef<unknown>(account); return w.current === account ? 'a' : 'b'; }
const image = useImage;`,
  effect: `function useImage(account: Known) { React.useEffect(() => { document.title = account.name ?? ''; }, [account]); return ''; }
const image = useImage;`,
  reduce: `function image(account: Known) { return Object.keys([account].reduce((o: any, a) => { o[a.slug!] = a.name; return o; }, {})).length; }`,
  class: `class H { constructor(private readonly w: Known) {} url() { return this.w.slug; } }
function image(account: Known) { return new H(account).url(); }`,
  text: `function image(account: Known) { return \`\${account.name}\`; }`,
  catch: `function image(account: Known) { try { return account.slug; } catch (e: any) { return e.message; } }`,
  spread: `function image(account: Known) { const w: Known = { ...account, name: 'x' }; return w.slug; }`,
  map: `function image(account: Known) { const m = new Map([['a', account]]); return m.get('a')?.slug; }`,
};

describe.each<BackendName>(['typescript', 'tsrs'])('a field read past the type of a place, on %s', (backend) => {
  let result: CheckResult;
  beforeAll(async () => {
    const said = Object.fromEntries(Object.entries(SAID).map(([name, [, code]]) => [name, code]));
    const all = { ...ASKED, ...said, ...NOTHING };
    result = await checkProject(
      SDL,
      Object.fromEntries(Object.entries(all).map(([name, code]) => [`${name}.tsx`, HEAD + code + TAIL])),
      backend,
    );
  }, compileLimit(8));
  const errors = (name: string) =>
    result.diagnostics.filter((each) => each.severity === 'error' && each.file.endsWith(`/${name}.tsx`));
  const document = (name: string) =>
    result.operations.find((each) => each.name.toLowerCase() === `${name.toLowerCase()}_gquery`)!.document;

  it.each(Object.keys(ASKED))('%s asks for the field', (name) => {
    expect(errors(name).map((each) => each.message)).toEqual([]);
    expect(document(name)).toContain('imageUrl');
  });

  it.each(Object.entries(SAID).map(([name, [code]]) => [name, code]))('%s is %s', (name, code) => {
    expect([...new Set(errors(name).map((each) => each.code))]).toEqual([code]);
  });

  it.each(Object.keys(NOTHING))('%s asks for nothing more', (name) => {
    expect(errors(name).map((each) => each.message)).toEqual([]);
    expect(document(name)).not.toContain('imageUrl');
  });
});

/** A type that is a list of itself has no last item to look into. */
it.each<BackendName>(['typescript', 'tsrs'])(
  'a list of itself beside the data is looked into once, on %s',
  async (backend) => {
    const { operations, diagnostics } = await checkProject(
      SDL,
      {
        'App.tsx': `import { startQuery } from './graphql';
type Known = { slug?: string | null; name?: string | null };
type Tree = Tree[];
const depth = (tree: Tree): number => tree.length;
const both = (given: { account: Known; tree: Tree }) => (given as any).account.imageUrl + depth(given.tree);
export function G() { return <b>{both({ account: startQuery().account, tree: [[]] })}</b>; }`,
      },
      backend,
    );
    expect(diagnostics.map((each) => each.message)).toEqual([]);
    expect(operations[0]!.document).toContain('imageUrl');
  },
  compileLimit(5),
);
