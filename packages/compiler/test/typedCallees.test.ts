/**
 * A function called through a type written apart from it (`const table: { run: (what: { id: string }) => string } = { run:
 * credit }`): the type names the fields a call may hand over, and the function there may read more (a cast, a wider type,
 * any). The query asks for what each function the callee may be reads, or an error says where it is lost. Everyday code
 * of such types reads nothing more, and stays as it is.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkEdits, checkProject } from './small-project.ts';

const SDL = `
type Query { account: Account! accounts: [Account!]! }
type Account { id: ID! slug: String name: String imageUrl: String kind: String! owner: Account tags: [Tag!]! }
type Tag { key: String! value: String! }
`;
const HEAD = `import * as React from 'react';
import { startQuery } from './graphql';
type Id = { id: string };
type F = (what: Id) => string;
type C = React.ComponentType<{ x: Id }>;
type Row = { id: string; name?: string | null; slug?: string | null };
type Fmt = (row: Row) => string;
const plain = (what: Id) => what.id;
const credit = (what: Id) => String((what as any).imageUrl);
const wide = (what: { id: string; imageUrl?: string | null }) => String(what.imageUrl);
const Plain = (p: { x: Id }) => <i>{p.x.id}</i>;
const Wide = (p: { x: { id: string; imageUrl?: string | null } }) => <i>{p.x.imageUrl}</i>;
const Cast = (p: { x: Id }) => <i>{(p.x as any).imageUrl}</i>;
const AnyC = (p: { x: any }) => <i>{p.x.imageUrl}</i>;
`;
type Form = readonly [declared: string, rendered: string];
const module = ([declared, rendered]: Form) =>
  `${HEAD}${declared}\nexport function G() { const q = startQuery(); const account = q.account; return <b>${rendered}</b>; }\n`;

/** The query asks for the field. */
const ASKED: Record<string, Form> = {
  constTyped: ['const pick: F = wide;', '{pick(account)}'],
  constCast: ['const pick: F = credit;', '{pick(account)}'],
  letSet: ['let pick: F = plain; pick = credit;', '{pick(account)}'],
  table: ['const table: { readonly run: F } = { run: credit };', '{table.run(account)}'],
  tableInline: ['const table: { run: F } = { run: (what) => String((what as any).imageUrl) };', '{table.run(account)}'],
  tableMethod: [
    'const table: { run(what: Id): string } = { run(what) { return String((what as any).imageUrl); } };',
    '{table.run(account)}',
  ],
  tableRecord: ['const table: Record<string, F> = { run: wide };', '{table.run!(account)}'],
  tableSet: ['const table: { run: F } = { run: plain }; table.run = credit;', '{table.run(account)}'],
  tableSetKey: [
    'const table: Record<string, F> = {}; const add = (k: string, g: F) => { table[k] = g; }; add("x", credit);',
    '{table.x!(account)}',
  ],
  listPushed: ['const list: F[] = []; list.push(wide);', '{list.map((g) => g(account)).join()}'],
  mapSet: ['const shows = new Map<string, F>(); shows.set("a", credit);', '{shows.get("a")!(account)}'],
  setAdded: ['const shows = new Set<F>(); shows.add(credit);', '{[...shows].map((g) => g(account)).join()}'],
  setLooped: [
    'const shows = new Set<F>(); shows.add(credit); const all = (x: Id) => { for (const g of shows) g(x); return ""; };',
    '{all(account)}',
  ],
  tableAssigned: [
    'const table: { run: F } = { run: plain }; Object.assign(table, { run: credit });',
    '{table.run(account)}',
  ],
  storePicked: [
    'declare function create<T>(): (make: (set: (next: Partial<T>) => void) => T) => { (): T; <U>(pick: (state: T) => U): U; getState(): T }; type S = { last: string; seen: (o: Id) => void }; const use = create<S>()((set) => ({ last: "", seen: (o) => set({ last: credit(o) + (o as any).imageUrl }) })); const Pick = (p: { x: Id }) => { const seen = use((s) => s.seen); return <i onClick={() => seen(p.x)} />; };',
    '<Pick x={account} />',
  ],
  storeNested: [
    'declare function create<T>(): (make: (set: (next: Partial<T>) => void) => T) => { (): T; <U>(pick: (state: T) => U): U; getState(): T }; type S = { last: string; acts: { noted: (o: Id) => void } }; const use = create<S>()((set) => ({ last: "", acts: { noted: (o) => set({ last: (o as any).imageUrl }) } }));',
    '{(() => { const { noted } = use((s) => s.acts); return <i onClick={() => noted(account)} />; })()}',
  ],
  registered: [
    'type P = { badge?: (o: Id) => string }; const ps: P[] = []; const register = (p: P) => { ps.push(p); }; register({ badge: (o) => String((o as any).imageUrl) });',
    '{ps.map((p) => p.badge?.(account)).join()}',
  ],
  tableUnknown: [
    'const table: { run: F } = { run: (what: unknown) => (what as any).imageUrl };',
    '{table.run(account)}',
  ],
  returned: ['function give(): F { return credit; } const pick = give();', '{pick(account)}'],
  returnedTable: [
    'function give(): { run: F } { return { run: wide }; } const table = give();',
    '{table.run(account)}',
  ],
  chosen: ['const pick: F = Math.random() > 2 ? plain : credit;', '{pick(account)}'],
  either: ['declare const maybe: F | undefined; const pick: F = maybe ?? credit;', '{pick(account)}'],
  listed: ['const list: F[] = [credit]; const pick = (x: Id) => list.map((g) => g(x)).join();', '{pick(account)}'],
  listedWide: ['const list: F[] = [wide]; const pick = (x: Id) => list[0]!(x);', '{pick(account)}'],
  classField: ['class K { run: F = credit; } const table = new K();', '{table.run(account)}'],
  implementedFar: [
    'interface S { show(what: Id): string } class K1 { show(what: Id) { return what.id; } } class K2 extends K1 implements S { override show(what: Id) { return String((what as any).imageUrl); } } const box: { current: S | null } = { current: null }; export const init = () => { box.current = new K2(); };',
    '{box.current!.show(account)}',
  ],
  implementedUnsaid: [
    'interface S { draw(what: Id): string } class K { draw(what: Id) { return String((what as any).imageUrl); } } const box: { current: S | null } = { current: null }; export const init = () => { box.current = new K(); };',
    '{box.current!.draw(account)}',
  ],
  implemented: [
    'interface R { run(what: Id): string } class K implements R { run(what: Id) { return String((what as any).imageUrl); } } const table: R = new K();',
    '{table.run(account)}',
  ],
  aLossy: ['const table: { run: F } = { run: (w: any) => w.imageUrl };', '{table.run(account)}'],
  aWalkLossy: [
    'const table: { run: F } = { run: (w: any) => w.imageUrl }; const pick = (x: Id) => table.run(x);',
    '{pick(account)}',
  ],
  uSpread: ['', '{credit({ ...account })}'],
  dynStr: ['const table: Record<string, F> = { a: credit };', '{table[String(account.id)]!(account)}'],
  uMap: ['', '{[account].map(credit)}'],
  uMapConst: ['const by = credit;', '{[account].map(by)}'],
  uSort: [
    'const by = (a: Id, b: Id) => (a as any).imageUrl.localeCompare((b as any).imageUrl);',
    '{[account].sort(by).length}',
  ],
  sDefaultConst: [
    'const Cx = React.createContext<{ run: F }>({ run: credit });',
    '{React.useContext(Cx).run(account)}',
  ],
  fcWide: ['const Show: React.FC<{ x: Id }> = Wide;', '<Show x={account} />'],
  fcCast: ['const Show: C = Cast;', '<Show x={account} />'],
  tagMember: ['const table: { A: C } = { A: Wide };', '<table.A x={account} />'],
  tagMemberCast: ['const table: { A: C } = { A: Cast };', '<table.A x={account} />'],
  tagTern: ['const Show: C = Math.random() > 1 ? Plain : Wide;', '<Show x={account} />'],
  tagProp: ['function Sh({ As, x }: { As: C; x: Id }) { return <As x={x} />; }', '<Sh As={Wide} x={account} />'],
  tagRet: ['function give(): C { return Wide; } const Show = give();', '<Show x={account} />'],
  tagCreate: ['const Show: C = Wide;', '{React.createElement(Show, { x: account })}'],
  tagMemoCast: ['const Show: C = React.memo(Cast);', '<Show x={account} />'],
  objArg: [
    'const table: { run: (o: { x: Id }) => string } = { run: ({ x }) => String((x as any).imageUrl) };',
    '{table.run({ x: account })}',
  ],
  objArgWide: [
    'const table: { run: (o: { x: Id }) => string } = { run: (o: { x: { id: string; imageUrl?: string | null } }) => String(o.x.imageUrl) };',
    '{table.run({ x: account })}',
  ],
  listArg: [
    'const table: { run: (o: Id[]) => string } = { run: (o) => String((o[0] as any).imageUrl) };',
    '{table.run([account])}',
  ],
  listArgWide: [
    'const table: { run: (o: readonly Id[]) => string } = { run: (o: readonly { id: string; imageUrl?: string | null }[]) => String(o[0]?.imageUrl) };',
    '{table.run([account])}',
  ],
  spreadInto: ['const table: { run: (o: Id) => string } = { run: credit };', '{table.run({ ...account })}'],
  optCall: ['const table: { run?: F } = { run: credit };', '{table.run?.(account)}'],
  dynKey: ['const table: Record<string, F> = { a: credit }; declare const key: string;', '{table[key]?.(account)}'],
  mapGet: ['const table = new Map<string, F>([["a", credit]]);', '{table.get("a")?.(account)}'],
  callCall: ['const table: { run: F } = { run: credit };', '{table.run.call(null, account)}'],
  stateFn: ['', '{React.useMemo<F>(() => credit, [])(account)}'],
  cbFn: ['', '{React.useCallback<F>((w) => String((w as any).imageUrl), [])(account)}'],
  refHeld: ['', '{React.useRef<F>(credit).current(account)}'],
  sortFn: [
    'const by: (a: Id, b: Id) => number = (a, b) => (a as any).imageUrl.localeCompare((b as any).imageUrl);',
    '{[account].sort(by).length}',
  ],
  mapFn: ['const by: F = credit;', '{[account].map(by)}'],
  mapTable: ['const table: { by: F } = { by: credit };', '{[account].map(table.by)}'],
  mapTableWide: ['const table: { by: F } = { by: wide };', '{[account].map(table.by)}'],
  mapRetWide: ['function give(): F { return wide; }', '{[account].map(give())}'],
  walkTableWide: ['const table: { by: F } = { by: wide }; const pick = (x: Id) => table.by(x);', '{pick(account)}'],
  walkTableAny: [
    'const table: { by: F } = { by: (x: any) => x.imageUrl }; const pick = (x: Id) => table.by(x);',
    '{pick(account)}',
  ],
  walkTableUnknown: [
    'const table: { by: F } = { by: (x: unknown) => (x as any).imageUrl }; const pick = (x: Id) => table.by(x);',
    '{pick(account)}',
  ],
  walkTag: [
    'const table: { A: C } = { A: Wide }; const Pick2 = (p: { x: Id }) => <table.A x={p.x} />;',
    '<Pick2 x={account} />',
  ],
  walkTagAny: [
    'const table: { A: C } = { A: AnyC }; const Pick2 = (p: { x: Id }) => <table.A x={p.x} />;',
    '<Pick2 x={account} />',
  ],
  walkMap: [
    'const table: { by: F } = { by: wide }; const pick = (x: Id) => [x].map(table.by).join();',
    '{pick(account)}',
  ],
};

/** An error says where it is lost. */
const SAID: Record<string, readonly [code: string, ...Form]> = {
  json: ['TACTIQL1351', 'const table: { run: F } = { run: (w: any) => JSON.stringify(w) };', '{table.run(account)}'],
  givenBack: ['TACTIQL1007', 'const table: { run: F } = { run: (w: any) => w };', '{table.run(account)}'],
  rest: ['TACTIQL1160', 'const table: { run: F } = { run: (...a: any[]) => a[0].imageUrl };', '{table.run(account)}'],
};

/** Nothing more is read: no field more, and no error. */
const NOTHING: Record<string, Form> = {
  aOk: ['const table: { run: F } = { run: (w: any) => w.id };', '{table.run(account)}'],
  aLog: ['const table: { run: F } = { run: (w: any) => { console.log(w); return ""; } };', '{table.run(account)}'],
  aDestr: ['const table: { run: F } = { run: (w: any) => { const { id } = w; return id; } };', '{table.run(account)}'],
  aNone: ['const table: { run: F } = { run: (w: any) => "x" };', '{table.run(account)}'],
  aSecond: [
    'const table: { run: (w: Id, o: { n: number }) => string } = { run: (w: Id, o: any) => w.id + o.slug };',
    '{table.run(account, { n: 1 })}',
  ],
  aWalkOk: [
    'const table: { run: F } = { run: (w: any) => w.id }; const pick = (x: Id) => table.run(x);',
    '{pick(account)}',
  ],
  otherType: [
    'interface S { paint(what: Id): string } class K implements S { paint(what: Id) { return what.id; } } interface Log { paint(what: any): string } class L implements Log { paint(what: any) { return JSON.stringify(what); } } const logs: Log[] = [new L(), { paint: (what: any) => JSON.stringify(what) }]; const box: { current: S | null } = { current: null }; export const init = () => { box.current = new K(); return logs; };',
    '{box.current!.paint(account)}',
  ],
  otherStore: [
    'declare function create<T>(): (make: (set: (next: Partial<T>) => void) => T) => { (): T; <U>(pick: (state: T) => U): U; getState(): T }; type S = { last: string; seen: (o: Id) => void }; const use = create<S>()((set) => ({ last: "", seen: (o) => set({ last: o.id }) }));',
    '{(() => { const seen = use((s) => s.seen); return <i onClick={() => { seen(account); use.getState().seen(account); }} />; })()}',
  ],
  sortMember: [
    'type Col<T> = { key: string; cell: (row: T) => React.ReactNode; sort?: (a: T, b: T) => number }; const columns: Col<Row>[] = [{ key: "id", cell: (o) => o.id, sort: (a, b) => a.id.localeCompare(b.id) }]; function Table<T extends { id: string }>({ rows, columns }: { rows: readonly T[]; columns: readonly Col<T>[] }) { const c = columns.find((x) => x.key === "id"); const sorted = c?.sort ? [...rows].sort(c.sort) : rows; return <>{sorted.map((r) => <p key={r.id}>{columns.map((x) => <i key={x.key}>{x.cell(r)}</i>)}</p>)}</>; }',
    '<Table rows={q.accounts} columns={columns} />',
  ],
  otherMember: ['const table: { run: F; more: F } = { run: plain, more: credit };', '{table.run(account)}'],
  otherSet: [
    'const table: { run: F; more: F } = { run: plain, more: plain }; table.more = credit;',
    '{table.run(account)}',
  ],
  otherKey: [
    'const table: Record<"a" | "b" | "c", F> = { a: plain, b: plain, c: credit }; declare const k: "a" | "b";',
    '{table[k](account)}',
  ],
  fmtTable: [
    'const fmts: Record<string, Fmt> = { id: (r) => r.id, name: (r) => r.name ?? "", both: (r) => `${r.id} ${r.name}` };',
    '{Object.keys(fmts).map((k) => <i key={k}>{fmts[k]!(q.account)}</i>)}',
  ],
  fmtKeyof: [
    'const fmts = { id: (r: Row) => r.id, name: (r: Row) => r.name ?? "" } satisfies Record<string, Fmt>;',
    '{(Object.keys(fmts) as (keyof typeof fmts)[]).map((k) => <i key={k}>{fmts[k](q.account)}</i>)}',
  ],
  columns: [
    'type Col = { title: string; cell: (r: Row) => React.ReactNode }; const cols: Col[] = [{ title: "a", cell: (r) => r.id }, { title: "b", cell: (r) => <b>{r.name}</b> }];',
    '{q.accounts.map((a) => <tr key={a.id}>{cols.map((c) => <td key={c.title}>{c.cell(a)}</td>)}</tr>)}',
  ],
  columnsProp: [
    'type Col = { title: string; cell: (r: Row) => React.ReactNode }; const cols: Col[] = [{ title: "a", cell: (r) => r.id }]; function Grid({ rows, cols }: { rows: readonly Row[]; cols: Col[] }) { return <>{rows.map((r) => <tr key={r.id}>{cols.map((c) => <td key={c.title}>{c.cell(r)}</td>)}</tr>)}</>; }',
    '<Grid rows={q.accounts} cols={cols} />',
  ],
  sorters: [
    'const by: Record<"id" | "name", (a: Row, b: Row) => number> = { id: (a, b) => a.id.localeCompare(b.id), name: (a, b) => (a.name ?? "").localeCompare(b.name ?? "") }; declare const s: "id" | "name";',
    '{[...q.accounts].sort(by[s]).map((a) => a.id)}',
  ],
  handlers: [
    'const on: { open: (r: Row) => void; close?: (r: Row) => void } = { open: (r) => { console.log(r.id); } };',
    '<button onClick={() => { on.open(q.account); on.close?.(q.account); }} />',
  ],
  handlerProp: [
    'function Btn({ row, onPick }: { row: Row; onPick: (r: Row) => void }) { return <button onClick={() => onPick(row)}>{row.id}</button>; }',
    '<Btn row={q.account} onPick={(r) => console.log(r.id)} />',
  ],
  handlerState: [
    'function Btn({ row, onPick }: { row: Row; onPick: (r: Row) => void }) { return <button onClick={() => onPick(row)}>{row.id}</button>; } function Wrap({ row }: { row: Row }) { const [p, set] = React.useState<Row | null>(null); return <><Btn row={row} onPick={set} />{p?.name}</>; }',
    '<Wrap row={q.account} />',
  ],
  strategy: [
    'interface Shape { show(r: Row): string } class A implements Shape { show(r: Row) { return r.id; } } class B implements Shape { show(r: Row) { return r.name ?? ""; } } const pick = (n: number): Shape => (n > 1 ? new A() : new B());',
    '{pick(1).show(q.account)}',
  ],
  ctxActions: [
    'const Cx = React.createContext<{ pick: (r: Row) => void }>({ pick: () => {} }); function Pv({ children }: { children: React.ReactNode }) { const [id, set] = React.useState(""); return <Cx.Provider value={{ pick: (r) => set(r.id) }}>{id}{children}</Cx.Provider>; } function In({ row }: { row: Row }) { const { pick } = React.useContext(Cx); return <button onClick={() => pick(row)} />; }',
    '<Pv><In row={q.account} /></Pv>',
  ],
  guards: ['const isNamed: (r: Row) => boolean = (r) => !!r.name;', '{q.accounts.filter(isNamed).map((a) => a.id)}'],
  guardsAll: [
    'const checks: ((r: Row) => boolean)[] = [(r) => !!r.name, (r) => r.id !== ""];',
    '{q.accounts.filter((a) => checks.every((c) => c(a))).map((a) => a.id)}',
  ],
  noop: ['const noop = () => {}; const cb: (r: Row) => void = noop;', '<button onClick={() => cb(q.account)} />'],
  logUnknown: [
    'const t: { log: (r: Row) => void } = { log: (r: unknown) => console.log(r) };',
    '<button onClick={() => t.log(q.account)} />',
  ],
  logRest: [
    'const t: { log: (...a: Row[]) => void } = { log: (...a) => console.log(...a) };',
    '<button onClick={() => t.log(q.account)} />',
  ],
  logRestU: [
    'const t: { log: (r: Row) => void } = { log: (...a: unknown[]) => console.log(...a) };',
    '<button onClick={() => t.log(q.account)} />',
  ],
  consoleLog: [
    'const t: { log: (r: Row) => void } = { log: console.log };',
    '<button onClick={() => t.log(q.account)} />',
  ],
  generic: [
    'const t: { id: (r: Row) => string } = { id: <T extends { id: string }>(r: T) => r.id };',
    '{t.id(q.account)}',
  ],
  genericPick: [
    'const get = <K extends keyof Row>(k: K) => (r: Row) => r[k]; const t: Record<string, (r: Row) => React.ReactNode> = { a: get("id"), b: get("name") };',
    '{t.a!(q.account)}{t.b!(q.account)}',
  ],
  memoFn: [
    'function V({ row }: { row: Row }) { const show = React.useCallback((r: Row) => r.id, []); return <i>{show(row)}</i>; }',
    '<V row={q.account} />',
  ],
  memoTable: [
    'function V({ row }: { row: Row }) { const t = React.useMemo<Record<string, Fmt>>(() => ({ a: (r) => r.id }), []); return <i>{t.a?.(row)}</i>; }',
    '<V row={q.account} />',
  ],
  refFn: [
    'function V({ row, on }: { row: Row; on: (r: Row) => void }) { const ref = React.useRef(on); ref.current = on; React.useEffect(() => { ref.current(row); }, [row]); return null; }',
    '<V row={q.account} on={(r) => console.log(r.id)} />',
  ],
  comp: [
    'const t: Record<string, React.ComponentType<{ row: Row }>> = { a: ({ row }) => <i>{row.id}</i>, b: ({ row }) => <b>{row.name}</b> }; function V({ row, k }: { row: Row; k: string }) { const C = t[k] ?? t.a!; return <C row={row} />; }',
    '<V row={q.account} k="a" />',
  ],
  renderProp: [
    'function V({ row, render }: { row: Row; render: (r: Row) => React.ReactNode }) { return <>{render(row)}</>; }',
    '<V row={q.account} render={(r) => <i>{r.name}</i>} />',
  ],
  children: [
    'function V({ rows, children }: { rows: readonly Row[]; children: (r: Row) => React.ReactNode }) { return <>{rows.map(children)}</>; }',
    '<V rows={q.accounts}>{(r) => <i key={r.id}>{r.name}</i>}</V>',
  ],
  compose: [
    'const pipe = (...fs: ((r: Row) => Row)[]) => (r: Row) => fs.reduce((a, f) => f(a), r); const up = pipe((r) => ({ ...r, name: r.name?.toUpperCase() }), (r) => ({ ...r, slug: r.id }));',
    '{up(q.account).name}',
  ],
  curry: ['const has = (n: string) => (r: Row) => r.name === n;', '{q.accounts.filter(has("a")).map((a) => a.id)}'],
  keyFn: [
    'const key: (r: Row) => string = (r) => r.id; const index = (rows: readonly Row[]) => new Map(rows.map((r) => [key(r), r]));',
    '{index(q.accounts).get("a")?.name}',
  ],
  reducers: [
    'type Ac = { type: "set"; row: Row } | { type: "clear" }; const red = (s: Row | null, a: Ac): Row | null => (a.type === "set" ? a.row : null); function V({ row }: { row: Row }) { const [s, d] = React.useReducer(red, null); return <button onClick={() => d({ type: "set", row })}>{s?.name}</button>; }',
    '<V row={q.account} />',
  ],
  store: [
    'const listeners = new Set<(r: Row) => void>(); const emit = (r: Row) => listeners.forEach((l) => l(r)); listeners.add((r) => console.log(r.id));',
    '<button onClick={() => emit(q.account)} />',
  ],
  storeMap: [
    'const m = new Map<string, (r: Row) => string>([["a", (r) => r.id]]); m.set("b", (r) => r.name ?? "");',
    '{m.get("a")!(q.account)}',
  ],
  spreadTable: [
    'const base: Record<string, Fmt> = { a: (r) => r.id }; const t: Record<string, Fmt> = { ...base, b: (r) => r.name ?? "" };',
    '{t.a!(q.account)}',
  ],
  spreadArg: [
    'const t: { mk: (r: Row & { extra: number }) => string } = { mk: (r) => r.id + r.extra };',
    '{t.mk({ ...q.account, extra: 1 })}',
  ],
  spreadArgFn: [
    'const mk = (r: { id: string; imageUrl: string }) => r.id + r.imageUrl;',
    '{mk({ ...q.account, imageUrl: "x" })}',
  ],
  spreadCopy: ['const up = (r: Row): Row => ({ ...r, name: "x" });', '{up({ ...q.account }).id}'],
  spreadJsx: ['const Card = (r: Row) => <i>{r.id}{r.name}</i>;', '<Card {...q.account} />'],
  nested: [
    'const t: { tags: (r: { tags: readonly { key: string }[] }) => string } = { tags: (r) => r.tags.map((x) => x.key).join() };',
    '{t.tags(q.account)}',
  ],
  owner: [
    'const t: { o: (r: { owner?: { name?: string | null } | null }) => string } = { o: (r) => r.owner?.name ?? "" };',
    '{t.o(q.account)}',
  ],
  optParam: [
    'const t: { s: (r: Row, upper?: boolean) => string } = { s: (r, u = false) => (u ? r.id.toUpperCase() : r.id) };',
    '{t.s(q.account)}',
  ],
  letFn: ['let fmt: Fmt = (r) => r.id; export const setFmt = (f: Fmt) => { fmt = f; };', '{fmt(q.account)}'],
  dflt: [
    'function V({ row, fmt = (r: Row) => r.id }: { row: Row; fmt?: Fmt }) { return <i>{fmt(row)}</i>; }',
    '<V row={q.account} />',
  ],
  mutable: ['const h: { cur: Fmt | null } = { cur: null }; h.cur = (r) => r.id;', '{h.cur?.(q.account)}'],
  keyRead: [
    'const t: Record<string, (r: Row, k: keyof Row) => string> = { a: (r, k) => String(r[k]) };',
    '{t.a!(q.account, "name")}',
  ],
  objEntries: [
    'const t: Record<string, Fmt> = { a: (r) => r.id };',
    '{Object.entries(t).map(([k, g]) => <i key={k}>{g(q.account)}</i>)}',
  ],
  typeofFn: ['const show = (r: Row) => r.id; const alt: typeof show = (r) => r.name ?? "";', '{alt(q.account)}'],
  asyncFn: [
    'const save: (r: Row) => Promise<void> = async (r) => { await fetch("/x", { method: "POST", body: JSON.stringify({ id: r.id }) }); };',
    '<button onClick={() => void save(q.account)} />',
  ],
};

describe.each<BackendName>(['typescript', 'tsrs'])(
  'a function called by a type written apart from it, on %s',
  (backend) => {
    let result: CheckResult;
    beforeAll(async () => {
      const said = Object.fromEntries(Object.entries(SAID).map(([name, [, ...form]]) => [name, form as Form]));
      const all = { ...ASKED, ...said, ...NOTHING };
      const modules = Object.fromEntries(Object.entries(all).map(([name, form]) => [`${name}.tsx`, module(form)]));
      result = await checkProject(SDL, modules, backend);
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
  },
);

/** The function is in a module the one that calls it does not name: an edit of its body changes the query. */
it.each<BackendName>(['typescript', 'tsrs'])(
  'the query follows an edit of a function called by a type written apart from it, on %s',
  { timeout: compileLimit(6) },
  async (backend) => {
    const show = (read: string) => `export const show = (what: { id: string }) => String((what as any).${read});\n`;
    const table = (held: string) => `import { show } from './show';
type F = (what: { id: string }) => string;
export const table: Record<string, F> = { run: ${held} };
export const give = (): F => ${held};
`;
    const page = (called: string) => `import { startQuery } from './graphql';
import { give, table } from './table';
export function Page({ k }: { k: string }) { return <b>{${called}(startQuery().account)}{typeof give}{typeof table}{k}</b>; }
`;
    for (const called of ['table.run!', 'table[k]!', 'give()']) {
      const results = await checkEdits(
        SDL,
        { 'show.ts': show('imageUrl'), 'table.ts': table('show'), 'Page.tsx': page(called) },
        [{ 'show.ts': show('slug') }, { 'table.ts': table('(what) => what.id') }, { 'table.ts': table('show') }],
        backend,
      );
      const read = results.map(({ operations }) =>
        ['imageUrl', 'slug'].filter((field) => operations[0]!.document.includes(field)).join(),
      );
      expect([called, ...read]).toEqual([called, 'imageUrl', 'slug', '', 'slug']);
    }
  },
);
