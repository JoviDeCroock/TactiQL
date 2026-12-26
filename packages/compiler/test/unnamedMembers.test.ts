/**
 * Schema data put into a member whose type says nothing of it (`state?: unknown`), of an object that goes on through a
 * context, a state, a store, a const or a call, and read back there. The compiler does not follow the data through such a
 * member: read or handed on where it comes out, the data is an error where it is put in, and never a field that is missing
 * without a word. Each way in and out is a module of its own here, and also reads the artist's name, so that no other rule
 * about unread data says anything.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { artist(id: ID!): Artist }
type Artist { id: ID! slug: String! name: String }
`;
const HEAD = `import * as React from 'react';
import { startQuery } from './graphql';
type Loc = { pathname: string; state?: unknown };
declare function made(tag: string): React.FC<any>;
`;
const SLUG = 'const slug = (loc: Loc) => (loc.state as { slug?: string } | undefined)?.slug;';
const GIVEN = "const artist = startQuery().artist({ id: 'a' }); console.log(artist?.name);";

/** The slug is read of what the member holds, or may be: an error where the artist is put in. */
const LOST: Record<string, string> = {
  called: `SLUG
const make = (state: unknown): Loc => ({ pathname: '/', state });
export function G() { GIVEN return <b>{slug(make(artist))}</b>; }`,
  // Every way an expression hands a value on: an operator that assigns, a default, a field, a yield, a comma, a template.
  nullishAssigned: `const at = (loc: Loc) => { let s: unknown; s ??= loc.state; return (s as { slug?: string } | undefined)?.slug; };
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{at(loc)}</b>; }`,
  orAssigned: `const at = (loc: Loc) => { let s: unknown; s ||= loc.state; return (s as { slug?: string } | undefined)?.slug; };
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{at(loc)}</b>; }`,
  classFieldStart: `const at = (loc: Loc) => { class H { held = loc.state; slug() { return (this.held as { slug?: string } | undefined)?.slug; } } return new H().slug(); };
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{at(loc)}</b>; }`,
  parameterDefault: `const at = (loc: Loc) => ((s = loc.state) => (s as { slug?: string } | undefined)?.slug)();
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{at(loc)}</b>; }`,
  bindingDefault: `const at = (loc: Loc, o: { s?: unknown }) => { const { s = loc.state } = o; return (s as { slug?: string } | undefined)?.slug; };
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{at(loc, {})}</b>; }`,
  yielded: `function* each(loc: Loc) { yield loc.state; }
const at = (loc: Loc) => { for (const s of each(loc)) return (s as { slug?: string } | undefined)?.slug; return ''; };
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{at(loc)}</b>; }`,
  taggedTemplate: `const tag = (_: TemplateStringsArray, s: unknown) => (s as { slug?: string } | undefined)?.slug;
const at = (loc: Loc) => tag\`\${loc.state}\`;
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{at(loc)}</b>; }`,
  comma: `const at = (loc: Loc) => { const s = (0, loc.state); return (s as { slug?: string } | undefined)?.slug; };
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{at(loc)}</b>; }`,
  putNullish: `SLUG
export function G() { GIVEN const loc: Loc = { pathname: '/' }; loc.state ??= artist; return <b>{slug(loc)}</b>; }`,
  putField: `class Keep { static at(k: { held: unknown }) { return (k.held as { slug?: string } | undefined)?.slug; } }
export function G() { GIVEN class K { held: unknown = artist; } return <b>{Keep.at(new K())}</b>; }`,
  constHere: `SLUG
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{slug(loc)}</b>; }`,
  ctxMember: `SLUG
const C = React.createContext<Loc>({ pathname: '/' });
function In() { return <b>{slug(React.useContext(C))}</b>; }
export function G() { GIVEN return <C.Provider value={{ pathname: '/', state: artist }}><In /></C.Provider>; }`,
  list: `SLUG
export function G() { GIVEN const all: Loc[] = [{ pathname: '/', state: artist }]; return <b>{all.map(slug)}</b>; }`,
  mapMember: `SLUG
const m = new Map<string, Loc>();
export function In() { return <b>{slug(m.get('a')!)}</b>; }
export function G() { GIVEN m.set('a', { pathname: '/', state: artist }); return null; }`,
  memo: `SLUG
export function G() { GIVEN const loc = React.useMemo<Loc>(() => ({ pathname: '/', state: artist }), [artist]); return <b>{slug(loc)}</b>; }`,
  moduleObj: `SLUG
const kept: { loc: Loc } = { loc: { pathname: '/' } };
export function In() { return <b>{slug(kept.loc)}</b>; }
export function G() { GIVEN kept.loc.state = artist; return null; }`,
  prop: `SLUG
function In({ to }: { to: Loc }) { return <b>{slug(to)}</b>; }
export function G() { GIVEN return <In to={{ pathname: '/', state: artist }} />; }`,
  reducer: `SLUG
const reduce = (_: Loc, next: Loc) => next;
export function G() { GIVEN const [loc, send] = React.useReducer(reduce, { pathname: '/' }); return <i onClick={() => send({ pathname: '/', state: artist })}>{slug(loc)}</i>; }`,
  ref: `SLUG
export function G() { GIVEN const r = React.useRef<Loc>({ pathname: '/' }); r.current = { pathname: '/', state: artist }; return <b>{slug(r.current)}</b>; }`,
  returned: `SLUG
function useLoc(): Loc { GIVEN return { pathname: '/', state: artist }; }
export function G() { return <b>{slug(useLoc())}</b>; }`,
  stateInit: `SLUG
export function G() { GIVEN const [loc] = React.useState<Loc>({ pathname: '/', state: artist }); return <i>{slug(loc)}</i>; }`,
  stateSet: `SLUG
export function G() { GIVEN const [loc, set] = React.useState<Loc>({ pathname: '/' }); return <i onClick={() => set({ pathname: '/', state: artist })}>{slug(loc)}</i>; }`,
  aliasRead: `const at = (loc: Loc) => { const s = loc.state as { slug?: string } | undefined; return s?.slug; };
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{at(loc)}</b>; }`,
  assign: `SLUG
export function G() { GIVEN const loc: Loc = Object.assign({ pathname: '/' }, { state: artist }); return <b>{slug(loc)}</b>; }`,
  chain: `type Held = { data: unknown };
const hold = (loc: Loc): Held => ({ data: loc.state });
const at = (h: Held) => (h.data as { slug?: string } | undefined)?.slug;
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{at(hold(loc))}</b>; }`,
  classCtor: `class Box { held: unknown; constructor(x: unknown) { this.held = x; } slug() { return (this.held as { slug?: string } | undefined)?.slug; } }
export function G() { GIVEN return <b>{new Box(artist).slug()}</b>; }`,
  objectCtor: `class A { loc: Loc; constructor(x: unknown) { this.loc = { pathname: '/', state: x }; } slug() { return (this.loc.state as { slug?: string } | undefined)?.slug; } }
export function G() { GIVEN return <b>{new A(artist).slug()}</b>; }`,
  pickedClass: `class A { constructor(public held: unknown) {} slug() { return ''; } }
class B { constructor(public held: unknown) {} slug() { return (this.held as { slug?: string } | undefined)?.slug; } }
export function G({ w }: { w: boolean }) { GIVEN const K = w ? A : B; return <b>{new K(artist).slug()}</b>; }`,
  privateCtor: `class A { #held: unknown; constructor(x: unknown) { this.#held = x; } slug() { return (this.#held as { slug?: string } | undefined)?.slug; } }
export function G() { GIVEN return <b>{new A(artist).slug()}</b>; }`,
  superCall: `class A { constructor(public held: unknown) {} }
class B extends A { constructor(x: unknown) { super(x); } slug() { return (this.held as { slug?: string } | undefined)?.slug; } }
export function G() { GIVEN return <b>{new B(artist).slug()}</b>; }`,
  classField: `class Box { constructor(public held: unknown) {} slug() { return (this.held as { slug?: string } | undefined)?.slug; } }
export function G() { GIVEN return <b>{new Box(artist).slug()}</b>; }`,
  ctxUntyped: `SLUG
const C = React.createContext<Loc>({ pathname: '' });
function In() { return <b>{slug(React.useContext(C))}</b>; }
export function G() { GIVEN const loc = { pathname: '/', state: artist }; return <C.Provider value={loc}><In /></C.Provider>; }`,
  generic: `type Box<T> = { value: T };
const at = (b: Box<unknown>) => (b.value as { slug?: string } | undefined)?.slug;
export function G() { GIVEN const b: Box<unknown> = { value: artist }; return <b>{at(b)}</b>; }`,
  guardRead: `const has = (x: unknown): x is { slug: string } => !!x && typeof x === 'object' && 'slug' in x;
const at = (loc: Loc) => (has(loc.state) ? loc.state.slug : '');
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{at(loc)}</b>; }`,
  inRead: `const at = (loc: Loc) => (loc.state && typeof loc.state === 'object' && 'slug' in loc.state ? String(loc.state.slug) : '');
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{at(loc)}</b>; }`,
  jsonRead: `const at = (loc: Loc) => JSON.stringify(loc.state);
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{at(loc)}</b>; }`,
  keyRead: `const at = (loc: Loc) => (loc['state'] as { slug?: string } | undefined)?.slug;
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{at(loc)}</b>; }`,
  castKeyRead: `const at = (loc: Loc) => (loc['state' as 'state'] as { slug?: string } | undefined)?.slug;
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{at(loc)}</b>; }`,
  nested: `const at = (loc: Loc) => (loc.state as { of?: { slug?: string } }).of?.slug;
export function G() { GIVEN const loc: Loc = { pathname: '/', state: { of: artist } }; return <b>{at(loc)}</b>; }`,
  nestedList: `const at = (loc: Loc) => (loc.state as { slug?: string }[])[0]?.slug;
export function G() { GIVEN const loc: Loc = { pathname: '/', state: [artist] }; return <b>{at(loc)}</b>; }`,
  otherType: `type Other = { state?: unknown };
const at = (o: Other) => (o.state as { slug?: string } | undefined)?.slug;
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{at(loc)}</b>; }`,
  patternRead: `const at = ({ state }: Loc) => (state as { slug?: string } | undefined)?.slug;
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{at(loc)}</b>; }`,
  propOn: `function In({ state }: { state: unknown }) { return <b>{(state as { slug?: string } | undefined)?.slug}</b>; }
function Mid({ loc }: { loc: Loc }) { return <In state={loc.state} />; }
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <Mid loc={loc} />; }`,
  rowOf: `function Row({ options }: { options: { todo: unknown } }) { return <b>{(options.todo as { slug?: string }).slug}</b>; }
export function G() { GIVEN return <Row options={{ todo: artist }} />; }`,
  setElement: `SLUG
export function G() { GIVEN const loc: Loc = { pathname: '/' }; loc['state'] = artist; return <b>{slug(loc)}</b>; }`,
  setCastElement: `SLUG
export function G() { GIVEN const loc: Loc = { pathname: '/' }; loc['state' as const] = artist; return <b>{slug(loc)}</b>; }`,
  setMember: `SLUG
export function G() { GIVEN const loc: Loc = { pathname: '/' }; loc.state = artist; return <b>{slug(loc)}</b>; }`,
  spreadIn: `SLUG
export function G({ to }: { to: Loc }) { GIVEN const loc: Loc = { ...to, state: artist }; return <b>{slug(loc)}</b>; }`,
  stateUntyped: `SLUG
export function G() { GIVEN const [v, set] = React.useState<Loc>({ pathname: '' }); const next = { pathname: '/', state: artist }; return <i onClick={() => set(next)}>{slug(v)}</i>; }`,
  toAny: `const at = (o: { state?: any }) => o.state?.slug;
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{at(loc)}</b>; }`,
  twoDeep: `SLUG
const inner = (loc: Loc) => slug(loc);
export function G() { GIVEN return <b>{inner({ pathname: '/', state: artist })}</b>; }`,
  untypedTwoDeep: `SLUG
const inner = (loc: Loc) => { console.log((loc.state as { id?: string }).id); return slug(loc); };
export function G() { GIVEN const loc = { pathname: '/', state: artist }; return <b>{inner(loc)}</b>; }`,
  wholeCast: `const at = (loc: Loc) => (loc as { state?: { slug?: string } }).state?.slug;
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{at(loc)}</b>; }`,
  spreadToAny: `const Box = made('a');
const Plain = ({ to }: { to: Loc }) => <Box to={{ ...to }} />;
export function G() { GIVEN return <Plain to={{ pathname: '/', state: artist }} />; }`,
  contextToAny: `const Box = made('a');
const C = React.createContext<Loc>({ pathname: '/' });
function In() { const loc = React.useContext(C); return <Box to={{ ...loc }} />; }
export function G() { GIVEN return <C.Provider value={{ pathname: '/', state: artist }}><In /></C.Provider>; }`,
  wholeToAny: `const Box = made('a');
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; const all = { loc }; return <Box to={all} />; }`,
  valuesOf: `type Query = { query?: Record<string, string | Record<string, unknown> | null> };
const at = (q: Query) => (q.query?.of as { slug?: string } | undefined)?.slug;
export function G() { GIVEN const q: Query = { query: { of: { artist } } }; return <b>{at(q)}</b>; }`,
};

/** What each of them says, where it is not of `artist` put in as it is, with the advice to type the member. */
const SAID: Record<string, string[]> = {
  assign: ["TACTIQL1007 type-the-member: Object.assign({ pathname: '/' }, { state: artist })"],
  ctxUntyped: ['TACTIQL1007 type-the-member: loc'],
  nested: ['TACTIQL1007 type-the-member: { of: artist }'],
  nestedList: ['TACTIQL1007 type-the-member: [artist]'],
  stateUntyped: ['TACTIQL1007 type-the-member: next'],
  toAny: ['TACTIQL1160 type-parameter: loc', 'TACTIQL1007 type-the-member: artist'],
  twoDeep: ['TACTIQL1007 type-with-fields: artist'],
  untypedTwoDeep: ['TACTIQL1007 type-the-member: loc'],
  valuesOf: ['TACTIQL1007 type-the-member: { of: { artist } }'],
};

/** Followed: the slug is in the query. */
const ASKED: Record<string, string> = {
  propDirect: `function In({ state }: { state: unknown }) { return <b>{(state as { slug?: string }).slug}</b>; }
export function G() { GIVEN return <In state={artist} />; }`,
  record: `export function G() { GIVEN const [r, set] = React.useState<Record<string, unknown>>({}); return <i onClick={() => set({ a: artist })}>{(r.a as { slug?: string })?.slug}</i>; }`,
  refDirect: `export function G() { GIVEN const r = React.useRef<unknown>(null); r.current = artist; return <b>{(r.current as { slug?: string })?.slug}</b>; }`,
  stateDirect: `export function G() { GIVEN const [v, set] = React.useState<unknown>(null); return <i onClick={() => set(artist)}>{(v as { slug?: string })?.slug}</i>; }`,
  moduleLet: `let kept: unknown;
export function In() { return <b>{(kept as { slug?: string })?.slug}</b>; }
export function G() { GIVEN kept = artist; return null; }`,
  argDirect: `SLUG
export function G() { GIVEN return <b>{slug({ pathname: '/', state: artist })}</b>; }`,
  constDirect: `export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{(loc.state as { slug?: string } | undefined)?.slug}</b>; }`,
  constUntyped: `SLUG
export function G() { GIVEN const loc = { pathname: '/', state: artist }; return <b>{slug(loc)}</b>; }`,
  genericInferred: `type Box<T> = { value: T };
const at = (b: Box<unknown>) => (b.value as { slug?: string } | undefined)?.slug;
export function G() { GIVEN const b = { value: artist }; return <b>{at(b)}</b>; }`,
};

/** Nothing is read of the artist where it comes out. */
const QUIET: Record<string, string> = {
  handOn: `const copy = (loc: Loc): Loc => ({ pathname: 'x', state: loc.state });
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{copy(loc).pathname}</b>; }`,
  other: `type Other = { state?: unknown };
export function G({ o }: { o: Other }) { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{loc.state ? 'a' : 'b'}{(o.state as { slug?: string }).slug}</b>; }`,
  propTested: `function In({ state }: { state: unknown }) { return <b>{state ? 'a' : 'b'}</b>; }
function Mid({ loc }: { loc: Loc }) { return <In state={loc.state} />; }
export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <Mid loc={loc} />; }`,
  test: `export function G() { GIVEN const loc: Loc = { pathname: '/', state: artist }; return <b>{loc.state ? 'a' : 'b'}{typeof loc.state}</b>; }`,
  counted: `type Rows = { rows: unknown[] };
const count = (all: Rows) => all.rows.length;
export function G() { GIVEN const all: Rows = { rows: [artist] }; return <b>{count(all)}</b>; }`,
  plainSpread: `const Box = made('a');
const make = (pathname: string, state?: unknown): Loc => ({ pathname, state });
export function G() { GIVEN const location = make(\`/\${artist?.name}\`); return <Box to={{ ...location, state: { open: true } }} />; }`,
  comparedByHook: `function In({ loc }: { loc: Loc }) { React.useEffect(() => { console.log(loc.pathname); }, [loc.state]); return null; }
export function G() { GIVEN return <In loc={{ pathname: '/', state: artist }} />; }`,
};

/** The type, what puts the artist in and what reads it, each in a module of its own. */
const APART = {
  'loc.ts': 'export type Loc = { pathname: string; state?: unknown };\n',
  'reads.ts': `import type { Loc } from './loc';\nexport ${SLUG}\n`,
  'Gives.tsx': `import { startQuery } from './graphql';
import type { Loc } from './loc';
import { slug } from './reads';
export function Gives() { ${GIVEN} const loc: Loc = { pathname: '/', state: artist }; return <b>{slug(loc)}</b>; }
`,
};

const sourceOf = (code: string) => HEAD + code.replaceAll('SLUG', SLUG).replaceAll('GIVEN', GIVEN) + '\n';

describe.each<BackendName>(['typescript', 'tsrs'])('data in a member typed unknown on %s', (backend) => {
  let result: CheckResult;
  beforeAll(async () => {
    const forms = { ...LOST, ...ASKED, ...QUIET };
    result = await checkProject(
      SDL,
      {
        ...APART,
        ...Object.fromEntries(Object.entries(forms).map(([name, code]) => [`${name}.tsx`, sourceOf(code)])),
      },
      backend,
    );
  }, compileLimit(20));
  const errors = (name: string) =>
    result.diagnostics.filter((each) => each.severity === 'error' && each.file.endsWith(`/${name}.tsx`));
  const asked = (name: string) =>
    result.operations.some((each) => each.name.startsWith(`${name}_`) && /\bslug\b/.test(each.document));

  it('is an error where the data is put in when something reads it where it comes out', () => {
    /** The text an error is reported at, after the line that gets the artist. */
    const textAt = (source: string, { start, end }: { start: number; end: number }) =>
      source.slice(Math.max(start, source.indexOf(GIVEN) + GIVEN.length), end);
    const said = Object.entries(LOST).map(([name, code]) => [
      name,
      errors(name).map((each) => `${each.code} ${each.recipe}: ${textAt(sourceOf(code), each)}`),
    ]);
    expect(Object.fromEntries(said)).toEqual(
      Object.fromEntries(
        Object.keys(LOST).map((name) => [name, SAID[name] ?? ['TACTIQL1007 type-the-member: artist']]),
      ),
    );
  });

  it('says which member forgets the data and what takes it out', () => {
    expect(errors('returned').map((each) => `${each.code} ${each.message}`)).toMatchInlineSnapshot(`
      [
        "TACTIQL1007 "artist" is Artist data put into "state", typed unknown, which says nothing of its fields, and "loc.state as { slug?: string } | undefined" (line 5) takes it from there: the compiler does not follow the data through that member, so what is read of it is not fetched. Type "state" with the data's type (Artist), or put in a plain object of the fields that are read.",
      ]
    `);
  });

  it('is followed as before where the compiler follows it', () => {
    const names = Object.keys(ASKED);
    expect(names.filter((name) => errors(name).length || !asked(name))).toEqual([]);
  });

  it('is no error where nothing is read of it', () => {
    expect(Object.keys(QUIET).flatMap(errors)).toEqual([]);
  });

  it('is found across modules', () => {
    expect(errors('Gives').map((each) => each.code)).toEqual(['TACTIQL1007']);
    expect(errors('Gives')[0]!.message).toContain('reads.ts:2');
  });
});

/** `<Box to={{ ...location, state: { open: true } }} />` holds no data, whatever was looked at before it. */
describe.each<BackendName>(['typescript', 'tsrs'])(
  'a place looked into after one nested too deep, on %s',
  (backend) => {
    const plain = '<Box to={{ ...location, state: { open: true } }} />';
    const nested = '<Box to={{ ...deep() }} />';
    it.each([
      ['alone', plain],
      ['before it', `<>${plain}${nested}</>`],
      ['after it', `<>${nested}${plain}</>`],
    ])(
      '%s is no error',
      async (_, body) => {
        const { diagnostics } = await checkProject(
          SDL,
          {
            'App.tsx': `${HEAD}type Deep = { a: { b: { c: Loc } } };
declare function deep(): Deep;
const Box = made('a');
const make = (pathname: string, state?: unknown): Loc => ({ pathname, state });
export function G() { ${GIVEN} const location = make(\`/\${artist?.name}\`); return ${body}; }
`,
          },
          backend,
        );
        expect(diagnostics.map((each) => each.message)).toEqual([]);
      },
      compileLimit(5),
    );
  },
);
