/**
 * A function that is called where it is not named: the columns of a table, the listeners a class keeps, what a context, a
 * store or another module holds. Each reads a field its type does not name (a cast, a wider type), and the query asks for
 * it wherever the project puts the function there. What only reads what its type names adds nothing, and neither does a
 * function put somewhere else of the same type.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkEdits, checkProject } from './small-project.ts';

const SDL = `
type Query { account: Account! accounts: [Account!]! badge: Badge! }
type Account { id: ID! slug: String name: String imageUrl: String owner: Account }
type Badge { id: ID! name: String imageUrl: String }
`;
/** A library of tables and stores, typed as the ones apps use are. */
const LIBRARY = {
  '../node_modules/tab/package.json': '{"name":"tab","version":"1.0.0","types":"index.d.ts"}',
  '../node_modules/tab/index.d.ts': `import * as React from 'react';
export interface TRow<T> { id: string; original: T }
export interface Cell<T> { row: TRow<T>; getValue(): unknown }
export type Render<P> = string | ((props: P) => React.ReactNode) | React.ComponentType<P>;
export interface Col<T> { id?: string; accessorKey?: keyof T & string; accessorFn?: (row: T, index: number) => unknown; header?: string; cell?: Render<{ row: TRow<T> }>; sort?: (a: TRow<T>, b: TRow<T>) => number; columns?: Col<T>[] }
export declare function useTable<T>(options: { data: readonly T[]; columns: readonly Col<T>[]; getRowId?: (row: T) => string }): { rows: TRow<T>[] };
export declare function flexRender<P>(render: Render<P> | undefined, props: P): React.ReactNode;
export declare function helper<T>(): { accessor(fn: (row: T) => unknown, col: Col<T>): Col<T>; display(col: Col<T>): Col<T>; columns(list: Col<T>[]): Col<T>[] };
export declare function sortBy<T>(list: readonly T[], ...by: ((item: T) => unknown)[]): T[];
export declare function create<S>(): (init: (set: (next: Partial<S>) => void, get: () => S) => S) => { (): S; <U>(pick: (state: S) => U): U; getState(): S; setState(next: Partial<S>): void };
`,
};
const HEAD = `import * as React from 'react';
import { startQuery } from './graphql';
import { flexRender, helper, useTable, sortBy, create, type Col } from 'tab';
type Row = { id: string; name?: string | null };
type F = (o: Row) => string;
const plain: F = (o) => o.id;
const credit = (o: Row) => String((o as any).imageUrl);
type W = Row & { imageUrl?: string | null };
`;
const GRID = `const Grid = ({ rows }: { rows: readonly Row[] }) => { const data = React.useMemo(() => [...rows], [rows]); const table = useTable({ data, columns }); return <>{table.rows.map((r) => <i key={r.id}>{flexRender(columns[0]!.cell, { row: r })}</i>)}</>; };
`;
const ROWS = '<Grid rows={q.accounts} />';
type Form = readonly [declared: string, rendered: string, others?: Record<string, string>];
const module = ([declared, rendered]: Form) => {
  // (An import comes first.)
  const [, first = '', rest = declared] = /^(import [^;]*;)(.*)$/s.exec(declared) ?? [];
  return `${first}${HEAD}${rest}\n${rendered === ROWS ? GRID : ''}export function G() { const q = startQuery(); return <b>${rendered}</b>; }\n`;
};

/** The query asks for the field. */
const ASKED: Record<string, Form> = {
  tAccessor: ['const columns: Col<Row>[] = [{ accessorFn: (o) => (o as W).imageUrl }];', ROWS],
  tAccessorAny: ['const columns: Col<Row>[] = [{ accessorFn: (o) => (o as any).imageUrl }];', ROWS],
  tCell: ['const columns: Col<Row>[] = [{ cell: ({ row: { original: o } }) => <b>{(o as W).imageUrl}</b> }];', ROWS],
  tCellCtx: ['const columns: Col<Row>[] = [{ cell: (c) => <b>{(c.row.original as W).imageUrl}</b> }];', ROWS],
  tCellAny: ['const columns: Col<Row>[] = [{ cell: (c) => <b>{(c.row.original as any).imageUrl}</b> }];', ROWS],
  tCellNamed: [
    'const Show = (c: { row: { original: Row } }) => <b>{(c.row.original as any).imageUrl}</b>; const columns: Col<Row>[] = [{ cell: Show }];',
    ROWS,
  ],
  tCellCalls: ['const columns: Col<Row>[] = [{ cell: (c) => credit(c.row.original) }];', ROWS],
  tNested: ['const columns: Col<Row>[] = [{ columns: [{ accessorFn: (o) => (o as W).imageUrl }] }];', ROWS],
  tHelper: [
    'const h = helper<Row>(); const columns = h.columns([h.accessor((o) => (o as W).imageUrl, { id: "x" })]);',
    ROWS,
  ],
  tHelperVar: [
    'const h = helper<Row>(); const img = h.accessor((o) => (o as W).imageUrl, { id: "x" }); const columns = [img];',
    ROWS,
  ],
  tSort: [
    'const columns: Col<Row>[] = [{ sort: (a, b) => String((a.original as W).imageUrl).localeCompare(b.id) }];',
    ROWS,
  ],
  tMade: [
    'const make = (): Col<Row> => ({ accessorFn: (o) => (o as W).imageUrl }); const columns: Col<Row>[] = [make()];',
    ROWS,
  ],
  tSpread: [
    'const base: Col<Row>[] = [{ accessorFn: (o) => (o as W).imageUrl }]; const columns: Col<Row>[] = [...base, { accessorKey: "id" }];',
    ROWS,
  ],
  tObjs: ['const columns: Col<Row>[] = []; columns.push({ accessorFn: (o) => (o as W).imageUrl });', ROWS],
  tProp: [
    'const columns: Col<Row>[] = []; const mine: Col<Row>[] = [{ accessorFn: (o) => (o as W).imageUrl }]; const G2 = (p: { rows: readonly Row[]; cols: Col<Row>[] }) => { const t = useTable({ data: p.rows, columns: p.cols }); return <>{t.rows.length}</>; };',
    '<G2 rows={q.accounts} cols={mine} />',
  ],
  tMemo: [
    'const columns: Col<Row>[] = []; const G2 = ({ rows }: { rows: readonly Row[] }) => { const cols = React.useMemo<Col<Row>[]>(() => [{ accessorFn: (o) => (o as W).imageUrl }], []); const t = useTable({ data: rows, columns: cols }); return <>{t.rows.length}</>; };',
    '<G2 rows={q.accounts} />',
  ],
  tOther: [
    'import { cols } from "./tOtherCols"; const columns = cols;',
    ROWS,
    {
      'tOtherCols.tsx':
        'import type { Col } from "tab"; type Row = { id: string; name?: string | null }; export const cols: Col<Row>[] = [{ accessorFn: (o) => (o as Row & { imageUrl?: string }).imageUrl }];',
    },
  ],
  lSort: [
    'const by = (o: Row) => (o as W).imageUrl; const L = ({ rows }: { rows: readonly Row[] }) => <>{sortBy(rows, by).length}</>;',
    '<L rows={q.accounts} />',
  ],
  lSortList: [
    'const by = [(o: Row) => (o as W).imageUrl]; const L = ({ rows }: { rows: readonly Row[] }) => <>{sortBy(rows, ...by).length}</>;',
    '<L rows={q.accounts} />',
  ],
  cSet: [
    'class Bus { private ls = new Set<F>(); on(l: F) { this.ls.add(l); } emit(o: Row) { this.ls.forEach((l) => l(o)); return ""; } } const bus = new Bus(); bus.on(credit);',
    '{bus.emit(q.account)}',
  ],
  cSetInline: [
    'class Bus { private ls = new Set<F>(); on(l: F) { this.ls.add(l); } emit(o: Row) { this.ls.forEach((l) => l(o)); return ""; } } const bus = new Bus(); bus.on((o) => String((o as W).imageUrl));',
    '{bus.emit(q.account)}',
  ],
  cList: [
    'class Bus { ls: F[] = []; on(l: F) { this.ls.push(l); } emit(o: Row) { for (const l of this.ls) l(o); return ""; } } const bus = new Bus(); bus.on(credit);',
    '{bus.emit(q.account)}',
  ],
  cPrivate: [
    'class Bus { #ls: F[] = []; on(l: F) { this.#ls.push(l); } emit(o: Row) { return this.#ls.map((l) => l(o)).join(); } } const bus = new Bus(); bus.on(credit);',
    '{bus.emit(q.account)}',
  ],
  cMap: [
    'class Reg { private m = new Map<string, F>(); set(k: string, l: F) { this.m.set(k, l); } run(k: string, o: Row) { return this.m.get(k)?.(o); } } const reg = new Reg(); reg.set("a", credit);',
    '{reg.run("a", q.account)}',
  ],
  cRec: [
    'class Reg { private m: Record<string, F> = {}; set(k: string, l: F) { this.m[k] = l; } run(k: string, o: Row) { return this.m[k]?.(o); } } const reg = new Reg(); reg.set("a", credit);',
    '{reg.run("a", q.account)}',
  ],
  cCtor: [
    'class Reg { private ls: F[]; constructor() { this.ls = []; } on(l: F) { this.ls.push(l); } run(o: Row) { return this.ls.map((l) => l(o)).join(); } } const reg = new Reg(); reg.on(credit);',
    '{reg.run(q.account)}',
  ],
  cOne: [
    'class Reg { private l: F | undefined; on(l: F) { this.l = l; } run(o: Row) { return this.l?.(o); } } const reg = new Reg(); reg.on(credit);',
    '{reg.run(q.account)}',
  ],
  cOutside: [
    'class Reg { ls: F[] = []; run(o: Row) { return this.ls.map((l) => l(o)).join(); } } const reg = new Reg(); reg.ls.push(credit);',
    '{reg.run(q.account)}',
  ],
  cItems: [
    'class Reg { private ps: { show: F }[] = []; add(p: { show: F }) { this.ps.push(p); } run(o: Row) { return this.ps.map((p) => p.show(o)).join(); } } const reg = new Reg(); reg.add({ show: credit });',
    '{reg.run(q.account)}',
  ],
  oObj: [
    'const bus = { ls: [] as F[], on(l: F) { this.ls.push(l); }, emit(o: Row) { return this.ls.map((l) => l(o)).join(); } }; bus.on(credit);',
    '{bus.emit(q.account)}',
  ],
  oMade: [
    'const make = () => { const ls = new Set<F>(); return { on: (l: F) => { ls.add(l); }, emit: (o: Row) => { ls.forEach((l) => l(o)); return ""; } }; }; const bus = make(); bus.on(credit);',
    '{bus.emit(q.account)}',
  ],
  oMadeRet: [
    'const make = () => { const ls: F[] = []; return { on(l: F) { ls.push(l); return () => ls.length; }, emit(o: Row) { return ls.map((l) => l(o)).join(); } }; }; const bus = make(); bus.on(credit);',
    '{bus.emit(q.account)}',
  ],
  xPush: [
    'import { fmts } from "./xPushReg"; const columns: Col<Row>[] = [];',
    '{fmts.map((f) => f(q.account)).join()}',
    {
      'xPushReg.ts': 'type Row = { id: string }; export const fmts: ((o: Row) => string)[] = [];',
      'xPushFill.ts': 'import { fmts } from "./xPushReg"; fmts.push((o) => String((o as any).imageUrl));',
    },
  ],
  xKey: [
    'import { fmts } from "./xKeyReg"; const columns: Col<Row>[] = [];',
    '{fmts["a"]!(q.account)}',
    {
      'xKeyReg.ts': 'type Row = { id: string }; export const fmts: Record<string, (o: Row) => string> = {};',
      'xKeyFill.ts':
        'import { fmts } from "./xKeyReg"; const k = Math.random() > 1 ? "a" : "b"; fmts[k] = (o) => String((o as any).imageUrl);',
    },
  ],
  xMap: [
    'import { fmts } from "./xMapReg"; const columns: Col<Row>[] = [];',
    '{fmts.get("a")!(q.account)}',
    {
      'xMapReg.ts': 'type Row = { id: string }; export const fmts = new Map<string, (o: Row) => string>();',
      'xMapFill.ts': 'import { fmts } from "./xMapReg"; fmts.set("a", (o) => String((o as any).imageUrl));',
    },
  ],
  xFn: [
    'import { run } from "./xFnReg"; const columns: Col<Row>[] = [];',
    '{run(q.account)}',
    {
      'xFnReg.ts':
        'type Row = { id: string }; const fmts: ((o: Row) => string)[] = []; export const add = (f: (o: Row) => string) => { fmts.push(f); }; export const run = (o: Row) => fmts.map((f) => f(o)).join();',
      'xFnFill.ts': 'import { add } from "./xFnReg"; add((o) => String((o as any).imageUrl));',
    },
  ],
  xCls: [
    'import { bus } from "./xClsReg"; const columns: Col<Row>[] = [];',
    '{bus.emit(q.account)}',
    {
      'xClsReg.ts':
        'type Row = { id: string }; class Bus { private ls = new Set<(o: Row) => string>(); on(f: (o: Row) => string) { this.ls.add(f); } emit(o: Row) { this.ls.forEach((l) => l(o)); return ""; } } export const bus = new Bus();',
      'xClsFill.ts': 'import { bus } from "./xClsReg"; bus.on((o) => String((o as any).imageUrl));',
    },
  ],
  kDefault: [
    'const Ctx = React.createContext<F>(credit); const useF = () => React.useContext(Ctx); const L = ({ o }: { o: Row }) => { const f = useF(); return <>{f(o)}</>; };',
    '<L o={q.account} />',
  ],
  kDefaultObj: [
    'const Ctx = React.createContext<{ show: F }>({ show: credit }); const useF = () => React.useContext(Ctx); const L = ({ o }: { o: Row }) => { const { show } = useF(); return <>{show(o)}</>; };',
    '<L o={q.account} />',
  ],
  kDefaultDirect: [
    'const Ctx = React.createContext<{ show: F }>({ show: credit }); const L = ({ o }: { o: Row }) => { const { show } = React.useContext(Ctx); return <>{show(o)}</>; };',
    '<L o={q.account} />',
  ],
  kProvided: [
    'const Ctx = React.createContext<F>(plain); const useF = () => React.useContext(Ctx); const L = ({ o }: { o: Row }) => { const f = useF(); return <>{f(o)}</>; };',
    '<Ctx.Provider value={credit}><L o={q.account} /></Ctx.Provider>',
  ],
  kNull: [
    'const Ctx = React.createContext<{ show: F } | null>(null); const useF = () => { const c = React.useContext(Ctx); if (!c) throw new Error("x"); return c; }; const L = ({ o }: { o: Row }) => { const f = useF(); return <>{f.show(o)}</>; };',
    '<Ctx.Provider value={{ show: credit }}><L o={q.account} /></Ctx.Provider>',
  ],
  lSpreadArg: [
    'const all = (...os: Row[]) => os.map(credit).join(); const L = ({ rows }: { rows: readonly Row[] }) => <>{all(...rows)}</>;',
    '<L rows={q.accounts} />',
  ],
  uState: [
    'const L = ({ o }: { o: Row }) => { const [f, setF] = React.useState<F>(() => plain); React.useEffect(() => { setF(() => credit); }, []); return <>{f(o)}</>; };',
    '<L o={q.account} />',
  ],
  uRef: [
    'const L = ({ o }: { o: Row }) => { const ref = React.useRef<F[]>([]); ref.current.push(credit); return <>{ref.current.map((f) => f(o))}</>; };',
    '<L o={q.account} />',
  ],
  uRegister: [
    'const Ctx = React.createContext<{ add: (f: F) => void; run: F } | null>(null); const P = ({ children }: { children: React.ReactNode }) => { const ref = React.useRef<F[]>([]); const add = React.useCallback((f: F) => { ref.current.push(f); }, []); const run = React.useCallback((o: Row) => ref.current.map((f) => f(o)).join(), []); return <Ctx.Provider value={{ add, run }}>{children}</Ctx.Provider>; }; const Reg = () => { const { add } = React.useContext(Ctx)!; add(credit); return null; }; const L = ({ o }: { o: Row }) => <>{React.useContext(Ctx)!.run(o)}</>;',
    '<P><Reg /><L o={q.account} /></P>',
  ],
  uProps: [
    'const L = ({ o, fs }: { o: Row; fs: readonly F[] }) => <>{fs.map((f) => f(o))}</>; const M = (p: { o: Row; fs: readonly F[] }) => <L {...p} />;',
    '<M o={q.account} fs={[credit]} />',
  ],
  uOnAdd: [
    'const Child = ({ onAdd }: { onAdd: (f: F) => void }) => { onAdd(credit); return null; }; const L = ({ o }: { o: Row }) => { const fs: F[] = []; const put = (f: F) => { fs.push(f); }; return <><Child onAdd={put} />{fs.map((f) => f(o))}</>; };',
    '<L o={q.account} />',
  ],
  uStore: [
    'const useS = create<{ last: string; act: F }>()((set) => ({ last: "", act: (o) => { const l = String((o as W).imageUrl); set({ last: l }); return l; } })); const L = ({ o }: { o: Row }) => { const act = useS((s) => s.act); return <>{act(o)}</>; };',
    '<L o={q.account} />',
  ],
  uStoreGet: [
    'const useS = create<{ m: { act: F } }>()((set) => ({ m: { act: credit } })); const L = ({ o }: { o: Row }) => <>{useS.getState().m.act(o)}</>;',
    '<L o={q.account} />',
  ],
  uStoreSet: [
    'const useS = create<{ act: F }>()(() => ({ act: plain })); useS.setState({ act: credit }); const L = ({ o }: { o: Row }) => <>{useS().act(o)}</>;',
    '<L o={q.account} />',
  ],
  cSub: [
    'abstract class A { protected ls: F[] = []; run(o: Row) { return this.ls.map((l) => l(o)).join(); } } class B extends A { constructor() { super(); this.ls.push(credit); } } const b = new B();',
    '{b.run(q.account)}',
  ],
  cArg: [
    'class Reg { constructor(private readonly ls: readonly F[]) {} run(o: Row) { return this.ls.map((l) => l(o)).join(); } } const reg = new Reg([credit]);',
    '{reg.run(q.account)}',
  ],
  cOpt: [
    'class Reg { private f: F; constructor(options: { show: F }) { this.f = options.show; } run(o: Row) { const { f } = this; return f(o); } } const reg = new Reg({ show: credit });',
    '{reg.run(q.account)}',
  ],
  cUnsub: [
    'type L1 = { fn: F; once: boolean }; class Bus { private ls: L1[] = []; on = (fn: F, once = false) => { const l = { fn, once }; this.ls = [...this.ls, l]; return () => { this.ls = this.ls.filter((x) => x !== l); }; }; emit(o: Row) { for (const { fn } of this.ls) fn(o); return ""; } } const bus = new Bus(); bus.on(credit);',
    '{bus.emit(q.account)}',
  ],
  oPlugins: [
    'interface Plugin { name: string; render?: F } const plugins: Plugin[] = []; const use = (p: Plugin) => { plugins.push(p); }; use({ name: "a", render: credit }); const all = (o: Row) => plugins.map((p) => p.render?.(o)).join();',
    '{all(q.account)}',
  ],
  oAlias: [
    'const table: { fs: F[] } = { fs: [] }; const fs = table.fs; fs.push(credit); const all = (o: Row) => table.fs.map((f) => f(o)).join();',
    '{all(q.account)}',
  ],
  oFill: [
    'const fs: F[] = []; const fill = (list: F[]) => { list.push(credit); }; fill(fs); const all = (o: Row) => fs.map((f) => f(o)).join();',
    '{all(q.account)}',
  ],
  oSwitch: [
    'const pick = (k: string): F => { switch (k) { case "a": return credit; default: return plain; } }; const all = (o: Row) => pick("b")(o);',
    '{all(q.account)}',
  ],
  oEntries: [
    'const fs: Record<string, F> = { a: credit }; const all = (o: Row) => Object.entries(fs).map(([k, f]) => k + f(o)).join();',
    '{all(q.account)}',
  ],
  cSuper: [
    'class A { constructor(protected ls: readonly F[]) {} run(o: Row) { return this.ls.map((l) => l(o)).join(); } } class B extends A { constructor() { super([credit]); } } const b = new B();',
    '{b.run(q.account)}',
  ],
  cSuper2: [
    'class A { constructor(protected ls: readonly F[]) {} run(o: Row) { return this.ls.map((l) => l(o)).join(); } } class B extends A {} const b = new B([credit]);',
    '{b.run(q.account)}',
  ],
  oWire: [
    'const fs: F[] = []; const add = (f: F) => { fs.push(f); }; const wire = (to: (f: F) => void) => { to(credit); }; wire(add); const all = (o: Row) => fs.map((f) => f(o)).join();',
    '{all(q.account)}',
  ],
  oHook: [
    'const useFs = () => { const fs = React.useMemo(() => new Map<string, F>([["a", credit]]), []); return { get: (k: string) => fs.get(k), fs }; }; const L = ({ o }: { o: Row }) => { const { get } = useFs(); return <>{get("a")?.(o)}</>; };',
    '<L o={q.account} />',
  ],
  oReducer: [
    'type S = { fs: F[] }; const L = ({ o }: { o: Row }) => { const [s, d] = React.useReducer((s: S, f: F): S => ({ fs: [...s.fs, f] }), { fs: [] }); React.useEffect(() => { d(credit); }, []); return <>{s.fs.map((f) => f(o))}</>; };',
    '<L o={q.account} />',
  ],
  oAsync: [
    'const load = async (): Promise<F[]> => [credit]; const all = async (o: Row) => { const fs = await load(); return fs.map((f) => f(o)).join(); }; const L = ({ o }: { o: Row }) => { void all(o); return null; };',
    '<L o={q.account} />',
  ],
  oChain: [
    'const fs = [{ on: true, f: credit as F }]; const all = (o: Row) => fs.filter((x) => x.on).map((x) => x.f).map((f) => f(o)).join();',
    '{all(q.account)}',
  ],
  oFlat: [
    'const groups: { items: { f: F }[] }[] = [{ items: [{ f: credit }] }]; const all = (o: Row) => groups.flatMap((g) => g.items).map((x) => x.f(o)).join();',
    '{all(q.account)}',
  ],
  oStatic: [
    'class Reg { static fs: F[] = []; static run(o: Row) { return Reg.fs.map((f) => f(o)).join(); } } Reg.fs.push(credit);',
    '{Reg.run(q.account)}',
  ],
  oGetter: [
    'class Reg { private fs: F[] = []; get all() { return this.fs; } } const reg = new Reg(); reg.all.push(credit); const all = (o: Row) => reg.all.map((f) => f(o)).join();',
    '{all(q.account)}',
  ],
  oWeak: [
    'const reg = new WeakMap<object, F>(); const key = {}; reg.set(key, credit); const all = (o: Row) => reg.get(key)!(o);',
    '{all(q.account)}',
  ],
  oLet: [
    'let current: F = plain; const set = (f: F) => { current = f; }; set(credit); const all = (o: Row) => current(o);',
    '{all(q.account)}',
  ],
  oGetFn: [
    'const fs: F[] = []; const list = () => fs; list().push(credit); const all = (o: Row) => list().map((f) => f(o)).join();',
    '{all(q.account)}',
  ],
  mKeyed: [
    'const m = new Map<string, F>([["a", credit], ["b", plain]]); const all = (o: Row) => m.get("a")!(o);',
    '{all(q.account)}',
  ],
  mSet: [
    'const m = new Map<string, F>(); m.set("a", credit); const all = (o: Row) => m.get("a")!(o);',
    '{all(q.account)}',
  ],
  mPairs: [
    'const pairs: [string, F][] = [["a", credit]]; const m = new Map(pairs); const all = (o: Row) => m.get("a")!(o);',
    '{all(q.account)}',
  ],
  mList: [
    'const list = [{ k: "a", f: credit as F }]; const m = new Map(list.map((x) => [x.k, x.f])); const all = (o: Row) => m.get("a")!(o);',
    '{all(q.account)}',
  ],
  mFrom: ['const t = Object.fromEntries([["a", credit as F]]); const all = (o: Row) => t.a!(o);', '{all(q.account)}'],
  mSpread: [
    'const base = new Map<string, F>([["a", credit]]); const m = new Map([...base, ["b", plain]]); const all = (o: Row) => m.get("a")!(o);',
    '{all(q.account)}',
  ],
  gTableRows: [
    'const columns: Col<Row>[] = []; const DataTable = <T extends { id: string }>({ data, cols }: { data: readonly T[]; cols: Col<T>[] }) => { const t = useTable({ data, columns: cols }); return <>{t.rows.map((r) => cols.map((c) => flexRender(c.cell, { row: r })))}</>; }; const mine: Col<Row>[] = [{ accessorFn: (o) => (o as W).imageUrl }]; const L = ({ rows }: { rows: readonly Row[] }) => <DataTable data={rows} cols={mine} />;',
    '<L rows={q.accounts} />',
  ],
  gTableInline: [
    'const columns: Col<Row>[] = []; const DataTable = <T extends { id: string }>({ data, cols }: { data: readonly T[]; cols: Col<T>[] }) => { const t = useTable({ data, columns: cols }); return <>{t.rows.map((r) => cols.map((c) => flexRender(c.cell, { row: r })))}</>; }; const L = ({ rows }: { rows: readonly Row[] }) => <DataTable data={rows} cols={[{ accessorFn: (o) => (o as W).imageUrl }]} />;',
    '<L rows={q.accounts} />',
  ],
  gHook: [
    'const columns: Col<Row>[] = []; const useGrid = <T,>(data: readonly T[], cols: Col<T>[]) => useTable({ data, columns: cols }); const mine: Col<Row>[] = [{ accessorFn: (o) => (o as W).imageUrl }]; const L = ({ rows }: { rows: readonly Row[] }) => <>{useGrid(rows, mine).rows.length}</>;',
    '<L rows={q.accounts} />',
  ],
  gBus: [
    'class Bus<T> { private ls = new Set<(o: T) => string>(); on(l: (o: T) => string) { this.ls.add(l); } emit(o: T) { this.ls.forEach((l) => l(o)); return ""; } } const bus = new Bus<Row>(); bus.on(credit);',
    '{bus.emit(q.account)}',
  ],
  gScalars: [
    'class Bus<T> { private ls = new Set<(o: T) => string>(); on(l: (o: T) => string) { this.ls.add(l); } emit(o: T) { this.ls.forEach((l) => l(o)); return ""; } } const bus = new Bus<Row>(); bus.on(credit);',
    '{bus.emit(q.badge)}',
  ],
  gRun: [
    'const run = <T,>(fs: readonly ((o: T) => string)[], o: T) => fs.map((f) => f(o)).join(); const L = ({ o }: { o: Row }) => <>{run([credit], o)}</>;',
    '<L o={q.account} />',
  ],
  gList: [
    'const List = <T,>({ items, render }: { items: readonly T[]; render: (item: T) => string }) => <>{items.map((i) => render(i))}</>; const L = ({ rows }: { rows: readonly Row[] }) => <List items={rows} render={credit} />;',
    '<L rows={q.accounts} />',
  ],
  gShow: [
    'const Show = <T,>(p: { item: T; fs: readonly ((item: T) => string)[] }) => <>{p.fs.map((f) => f(p.item))}</>;',
    '<Show<Row> item={q.account} fs={[credit]} />',
  ],
  gPipe: [
    'const each = <T,>(items: readonly T[], f: (item: T) => string) => items.map((i) => f(i)); const both = <U,>(items: readonly U[], f: (item: U) => string) => each(items, f); const L = ({ rows }: { rows: readonly Row[] }) => <>{both(rows, credit)}</>;',
    '<L rows={q.accounts} />',
  ],
  hOpts: [
    'function show<T>({ item, fs }: { item: T; fs: readonly ((item: T) => string)[] }) { return fs.map((f) => f(item)).join(); } ',
    '{show<Row>({ item: q.account, fs: [credit] })}',
  ],
  hOptsInfer: [
    'function show<T>({ item, fs }: { item: T; fs: readonly ((item: T) => string)[] }) { return fs.map((f) => f(item)).join(); } ',
    '{show({ item: q.account as Row, fs: [credit] })}',
  ],
  hConstOpts: [
    'function show<T>({ item, fs }: { item: T; fs: readonly ((item: T) => string)[] }) { return fs.map((f) => f(item)).join(); } ',
    '{(() => { const o = { item: q.account, fs: [credit] }; return show<Row>(o); })()}',
  ],
  hItems: [
    'function showAll<T>({ items, f }: { items: readonly T[]; f: (item: T) => string }) { return items.map((i) => f(i)).join(); } ',
    '{showAll<Row>({ items: q.accounts, f: credit })}',
  ],
  hItemsIn: [
    'function showAll<T>({ items, f }: { items: readonly T[]; f: (item: T) => string }) { return items.map((i) => f(i)).join(); } ',
    '{showAll<Row>({ items: [q.account], f: credit })}',
  ],
  hDeep: [
    'function deep<T>(o: { data: { item: T }; f: (item: T) => string }) { return o.f(o.data.item); } ',
    '{deep<Row>({ data: { item: q.account }, f: credit })}',
  ],
  hCond: [
    'function show<T>({ item, fs }: { item: T; fs: readonly ((item: T) => string)[] }) { return fs.map((f) => f(item)).join(); } ',
    '{show<Row>({ item: q.accounts.length ? q.account : q.accounts[0]!, fs: [credit] })}',
  ],
  hSpread: [
    'function show<T>({ item, fs }: { item: T; fs: readonly ((item: T) => string)[] }) { return fs.map((f) => f(item)).join(); } const base = { fs: [credit] }; ',
    '{show<Row>({ ...base, item: q.account })}',
  ],
  hAlias: [
    'function show<T>({ item, fs }: { item: T; fs: readonly ((item: T) => string)[] }) { return fs.map((f) => f(item)).join(); } const sh = show; ',
    '{sh<Row>({ item: q.account, fs: [credit] })}',
  ],
  hNew: [
    'class Holder<T> { item: T; f: (item: T) => string; constructor(item: T, f: (item: T) => string) { this.item = item; this.f = f; } text() { return this.f(this.item); } } ',
    '{new Holder<Row>(q.account, credit).text()}',
  ],
  hWrap: [
    'const wrap = <T,>(x: T) => ({ run: (f: (x: T) => string) => f(x) }); ',
    '{wrap<Row>(q.account).run(credit)}',
  ],
  hInMap: [
    'class Bus<T> { private ls: ((o: T) => string)[] = []; on(l: (o: T) => string) { this.ls.push(l); } emit(o: T) { return this.ls.map((l) => l(o)).join(); } } const bus = new Bus<Row>(); bus.on(credit); ',
    '{q.accounts.map((a) => bus.emit(a)).join()}',
  ],
  hEach: [
    'class Bus<T> { private ls: ((o: T) => string)[] = []; on(l: (o: T) => string) { this.ls.push(l); } emit(o: T) { return this.ls.map((l) => l(o)).join(); } } const bus = new Bus<Row>(); bus.on(credit); ',
    '{(() => { const out: string[] = []; q.accounts.forEach((a) => { out.push(bus.emit(a)); }); return out.join(); })()}',
  ],
  hStoreT: [
    'class Cache<T> { private m = new Map<string, T>(); put(k: string, v: T) { this.m.set(k, v); return this; } show(k: string, f: (v: T) => string) { return f(this.m.get(k)!); } } const cache = new Cache<Row>(); ',
    '{cache.put("a", q.account).show("a", credit)}',
  ],
  hConstPlain: [
    'function show({ item, fs }: { item: Row; fs: readonly ((item: Row) => string)[] }) { return fs.map((f) => f(item)).join(); } ',
    '{(() => { const o = { item: q.account, fs: [credit] }; return show(o); })()}',
  ],
  hConstFrag: [
    'class Bus<T> { private ls: ((o: T) => string)[] = []; on(l: (o: T) => string) { this.ls.push(l); } emit(o: { row: T }) { return this.ls.map((l) => l(o.row)).join(); } } const bus = new Bus<Row>(); bus.on(credit); ',
    '{(() => { const o = { row: q.account }; return bus.emit(o); })()}',
  ],
};

/** Nothing is said, and the query does not ask for the field. */
const NOTHING: Record<string, Form> = {
  zApart: ['const other = <T,>(x: T) => String((x as any).imageUrl); ', '{other({ imageUrl: "x" })}{q.account.id}'],
  zTwoBuses: [
    'class Bus<T> { private ls: ((o: T) => string)[] = []; on(l: (o: T) => string) { this.ls.push(l); } emit(o: T) { return this.ls.map((l) => l(o)).join(); } } const bus = new Bus<Row>(); bus.on(credit); const noisy = new Bus<{ imageUrl: string }>(); ',
    '{q.account.id}{noisy.emit({ imageUrl: "x" })}',
  ],
  zTable: [
    'const columns: Col<Row>[] = [{ accessorKey: "name" }, { accessorFn: (o) => o.name, cell: (c) => <b>{c.row.original.id}</b> }];',
    ROWS,
  ],
  zHelper: [
    'const h = helper<Row>(); const columns = h.columns([h.accessor((o) => o.name, { id: "x" }), h.display({ cell: ({ row }) => <button>{row.original.id}</button> })]);',
    ROWS,
  ],
  zLog: ['const columns: Col<Row>[] = [{ cell: (c) => { console.log(c.row.original.id); return null; } }];', ROWS],
  zCopy: [
    'const columns: Col<Row>[] = [{ cell: (c) => { const r: Row = { ...c.row.original }; return r.id; } }];',
    ROWS,
  ],
  zBus: [
    'class Bus { private ls = new Set<F>(); on(l: F) { this.ls.add(l); return () => { this.ls.delete(l); }; } emit(o: Row) { this.ls.forEach((l) => l(o)); return ""; } } const bus = new Bus(); bus.on((o) => o.id);',
    '{bus.emit(q.account)}',
  ],
  zReg: [
    'class Reg { private m: Record<string, F> = {}; set(k: string, l: F) { this.m[k] = l; } run(k: string, o: Row) { return this.m[k]?.(o); } } const reg = new Reg(); reg.set("a", plain);',
    '{reg.run("a", q.account)}',
  ],
  zCtx: [
    'const Ctx = React.createContext<{ show: F }>({ show: plain }); const useF = () => React.useContext(Ctx); const L = ({ o }: { o: Row }) => { const { show } = useF(); return <>{show(o)}</>; };',
    '<L o={q.account} />',
  ],
  zNoop: [
    'const Ctx = React.createContext<{ show: (o: Row) => void }>({ show: () => {} }); const useF = () => React.useContext(Ctx); const L = ({ o }: { o: Row }) => { const { show } = useF(); return <i onClick={() => show(o)} />; };',
    '<Ctx.Provider value={{ show: (o) => console.log(o.id) }}><L o={q.account} /></Ctx.Provider>',
  ],
  yStore: [
    'const useS = create<{ act: F; other: F }>()(() => ({ act: plain, other: credit })); const L = ({ o }: { o: Row }) => { const act = useS((s) => s.act); return <>{act(o)}</>; };',
    '<L o={q.account} />',
  ],
  yKeyed: [
    'const fs = { a: credit, b: plain } as Record<string, F>; const all = (o: Row) => fs.b!(o);',
    '{all(q.account)}',
  ],
  yClick: [
    'const L = ({ o, onPick }: { o: Row; onPick: (o: Row) => void }) => <button onClick={() => onPick(o)}>{o.id}</button>;',
    '<L o={q.account} onPick={(o) => console.log(o.id)} />',
  ],
  yProps: [
    'const L = ({ o, a }: { o: Row; a: readonly F[]; b: readonly F[] }) => <>{a.map((f) => f(o))}</>;',
    '<L o={q.account} a={[plain]} b={[credit]} />',
  ],
  yMapKey: [
    'const m = new Map<string, F>([["a", credit], ["b", plain]]); m.set("c", credit); const all = (o: Row) => m.get("b")!(o);',
    '{all(q.account)}',
  ],
  yGeneric: [
    'const uniq = <T,>(items: readonly T[], by: (item: T) => unknown) => { const seen = new Set<unknown>(); return items.filter((i) => { const k = by(i); if (seen.has(k)) return false; seen.add(k); return true; }); }; const other = <T,>(x: T) => String((x as any).imageUrl); const L = ({ rows }: { rows: readonly Row[] }) => <>{uniq(rows, (r) => r.id).length}{other({ imageUrl: "x" })}</>;',
    '<L rows={q.accounts} />',
  ],
  yKeyof: [
    'const pluck = <T, K extends keyof T>(items: readonly T[], key: K) => items.map((i) => i[key]); const L = ({ rows }: { rows: readonly Row[] }) => <>{pluck(rows, "id").length}</>;',
    '<L rows={q.accounts} />',
  ],
};

describe.each<BackendName>(['typescript', 'tsrs'])(
  'a function kept somewhere and called from there, on %s',
  (backend) => {
    let result: CheckResult;
    beforeAll(async () => {
      const modules = Object.fromEntries(
        Object.entries({ ...ASKED, ...NOTHING }).flatMap(([name, form]) => [
          [`${name}.tsx`, module(form)],
          ...Object.entries(form[2] ?? {}),
        ]),
      );
      result = await checkProject(SDL, { ...LIBRARY, ...modules }, backend);
    }, compileLimit(12));
    const errors = (name: string) =>
      result.diagnostics
        .filter(
          (each) => each.severity === 'error' && each.file.includes(`/${name}`) && !each.file.includes(`/${name}s`),
        )
        .map((each) => each.message);
    const document = (name: string) =>
      result.operations.find((each) => each.name.toLowerCase() === `${name.toLowerCase()}_gquery`)!.document;

    it.each(Object.keys(ASKED))('%s asks for the field', (name) => {
      expect(errors(name)).toEqual([]);
      expect(document(name)).toContain('imageUrl');
    });

    it.each(Object.keys(NOTHING))('%s asks for nothing more', (name) => {
      expect(errors(name)).toEqual([]);
      expect(document(name)).not.toContain('imageUrl');
    });
  },
);

/** The function is put there by a module that the one calling it does not import: what it reads, and whether it is put there, changes the query. */
it.each<BackendName>(['typescript', 'tsrs'])(
  'the query follows an edit of a module that puts a function somewhere, on %s',
  { timeout: compileLimit(12) },
  async (backend) => {
    const row = 'type Row = { id: string };\n';
    const show = (read: string) => `(row) => String((row as any).${read})`;
    const places: Record<string, { kept: string; put: (show: string) => string; called: string }> = {
      list: {
        kept: 'export const kept: ((row: Row) => string)[] = [];',
        put: (it) => `kept.push(${it});`,
        called: 'kept.map((show) => show(account)).join()',
      },
      map: {
        kept: 'export const kept = new Map<string, (row: Row) => string>();',
        put: (it) => `kept.set('a', ${it});`,
        called: 'kept.get("a")?.(account)',
      },
      listeners: {
        kept: 'class Bus { #all = new Set<(row: Row) => string>(); on(show: (row: Row) => string) { this.#all.add(show); } emit(row: Row) { return [...this.#all].map((show) => show(row)).join(); } }\nexport const kept = new Bus();',
        put: (it) => `kept.on(${it});`,
        called: 'kept.emit(account)',
      },
      made: {
        kept: 'const make = () => { const all: ((row: Row) => string)[] = []; return { add: (show: (row: Row) => string) => { all.push(show); }, run: (row: Row) => all.map((show) => show(row)).join() }; };\nexport const kept = make();',
        put: (it) => `kept.add(${it});`,
        called: 'kept.run(account)',
      },
      store: {
        kept: "import { create } from 'tab';\nexport const kept = create<{ show: (row: Row) => string }>()(() => ({ show: (row) => row.id }));",
        put: (it) => `kept.setState({ show: ${it} });`,
        called: 'kept().show(account)',
      },
    };
    for (const [name, { kept, put, called }] of Object.entries(places)) {
      const fill = (read: string | undefined) =>
        `import { kept } from './kept';\n${read ? put(show(read)) : 'export const none = typeof kept;'}\n`;
      const results = await checkEdits(
        SDL,
        {
          ...LIBRARY,
          'kept.ts': `${row}${kept}\n`,
          'fill.ts': fill(undefined),
          'Page.tsx': `import { startQuery } from './graphql';\nimport { kept } from './kept';\nexport function Page() { const account = startQuery().account; return <b>{${called}}</b>; }\n`,
        },
        [{ 'fill.ts': fill('imageUrl') }, { 'fill.ts': fill('slug') }, { 'fill.ts': fill(undefined) }],
        backend,
      );
      const read = results.map(({ operations }) =>
        ['imageUrl', 'slug'].filter((field) => operations[0]!.document.includes(field)).join(),
      );
      expect([name, ...read]).toEqual([name, '', 'imageUrl', 'slug', '']);
    }
  },
);

/** Two classes behind one interface, two stores of one shape: what one reads by any key is said of the file that calls it, not of the other. */
it.each<BackendName>(['typescript', 'tsrs'])(
  'a function of the same type in another file changes nothing, on %s',
  { timeout: compileLimit(6) },
  async (backend) => {
    const own = (name: string, read: string) => `import { startQuery } from './graphql';
import type { Row, Show } from './types';
class ${name}Show implements Show { show(row: Row) { return ${read}; } }
const make = (): Show => new ${name}Show();
export function ${name}() { const it = make(); return <b>{it.show(startQuery().account)}</b>; }
`;
    const store = (name: string, read: string) => `import { startQuery } from './graphql';
import { create } from 'tab';
import type { Row, Seen } from './types';
const useSeen = create<Seen>()(() => ({ last: '', seen: (row: Row) => { console.log(${read}); } }));
export function ${name}() { const seen = useSeen((state) => state.seen); const account = startQuery().account; return <b onClick={() => seen(account)} />; }
`;
    const any = "(row as any)[localStorage.getItem('field')!]";
    const { diagnostics, operations } = await checkProject(
      SDL,
      {
        ...LIBRARY,
        'types.ts':
          'export type Row = { id: string };\nexport interface Show { show(row: Row): string }\nexport type Seen = { last: string; seen: (row: Row) => void };\n',
        'OwnId.tsx': own('OwnId', 'row.id'),
        'OwnAny.tsx': own('OwnAny', any),
        'OwnImage.tsx': own('OwnImage', '(row as any).imageUrl'),
        'StoreId.tsx': store('StoreId', 'row.id'),
        'StoreAny.tsx': store('StoreAny', any),
        'StoreImage.tsx': store('StoreImage', '(row as any).imageUrl'),
      },
      backend,
    );
    const said = diagnostics
      .filter(({ severity }) => severity === 'error')
      .map(({ file, code }) => `${file.split('/').at(-1)} ${code}`);
    expect(said.sort()).toEqual(['OwnAny.tsx TACTIQL1013', 'StoreAny.tsx TACTIQL1013']);
    const asks = operations
      .filter(({ document }) => document.includes('imageUrl'))
      .map(({ name }) => name.replace('Query', ''));
    expect(asks.sort()).toEqual(['OwnImage', 'StoreImage']);
  },
);
