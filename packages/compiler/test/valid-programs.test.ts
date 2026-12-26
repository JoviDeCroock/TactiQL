/**
 * Programs that were refused though they lose no field: found in code of an app that has nothing to do with its queries,
 * where an error blocks the whole app. Each beside its neighbour that does lose one, which stays an error.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { todos(limit: Int!): [Todo!]! user(id: ID!): UserOrError! }
type Todo { id: ID! text: String! }
type User { id: ID! name: String! }
type Failed { message: String! }
union UserOrError = User | Failed
`;

const PLAIN = `import * as React from 'react';
import { startQuery } from './graphql';

type Props = { style?: React.CSSProperties; options?: object };
const Input = React.forwardRef((props: Props, ref: React.ForwardedRef<HTMLInputElement>) => <input style={props.style} ref={ref} />);
export const Conditional = ({ wide }: { wide?: boolean }) => <Input style={{ ...(wide ? { width: 100 } : {}) }} />;
export const Either = ({ wide }: { wide?: boolean }) => <Input style={{ ...(wide && { width: 100 }) }} options={{ on: [1, 2] }} />;

const Widths = React.createContext<any>(null);
export function Settings({ children }: { children: React.ReactNode }) {
  const [width, setWidth] = React.useState(140);
  return <Widths.Provider value={{ width, grow: () => setWidth(width + 1), set(to: number) { setWidth(to); } }}>{children}</Widths.Provider>;
}

export function stubClipboard() {
  Object.assign(navigator, { clipboard: { writeText: () => {}, readText: async () => 'text' } });
}

declare function fn(run?: () => void): { (...args: unknown[]): unknown; calls: unknown[]; once(value: string): () => void };
declare const mocks: any;
export function stubWithMocks() {
  const writeText = fn();
  Object.assign(navigator, { clipboard: { writeText, readText: fn(() => {}).once('text') } });
  Object.assign(navigator, { clipboard: { writeText: mocks.fn(), readText: mocks } });
}

declare function styled(tag: (props: { to: { pathname: string } }) => React.ReactNode): React.FC<{ to: any }>;
const Link = styled(({ to }) => <a href={to.pathname} />);
export const Copied = ({ to }: { to: { pathname: string } }) => <Link to={{ ...to }} />;
// A router's location: a member typed unknown beside one typed any, which is an error where data is put into it.
type Location = { pathname: string; held?: unknown; state?: any };
export const Moved = ({ to }: { to: Location }) => <Link to={{ ...to, state: { moved: true } }} />;
export const Kept = ({ to }: { to: Location }) => <Link to={{ ...to }} />;

// Shared parts of an app: styles, handlers and a ref handed on to a component a library made.
declare function made<P>(tag: React.ComponentType<P> | string, options: { shown(): boolean }): (parts: TemplateStringsArray) => React.FC<any>;
const Box = made('div', { shown: () => true })\`padding: 0;\`;
type Handlers = { name: string; required?: boolean; onBlur?: React.FocusEventHandler; onChange(event: { target: { value: string } }): void };
export const Avatar = (props: Record<string, unknown> & { src?: string; style?: React.CSSProperties }) => (
  <Box style={{ ...props.style, backgroundImage: props.src ? \`url(\${props.src})\` : undefined, color: props.color as string | undefined }} />
);
export const Zone = ({ name, required, onBlur, onChange, ...props }: Handlers & { label: string }) => <Box {...{ name, required, onBlur, ...props }} onChange={onChange} />;
declare function Popper(props: { children(given: { style: React.CSSProperties; ref: React.Ref<any> }): React.ReactNode }): React.ReactNode;
export const Popup = () => <Popper>{({ style, ref }) => <Box {...{ style, ref }} />}</Popper>;
export class Search extends React.Component<{ button?: React.CSSProperties }> {
  render() { return <Box style={{ color: '#323334', ...this.props.button }} />; }
}
declare function initial(): object;
type Payee = { name: string | null; location?: { country: string; structured?: { city?: string } } | null };
const split = (name: string) => ({ first: name.split(' ')[0], last: name.split(' ')[1] });
export const form = (payee: Payee, alone: boolean) => {
  const signer = split(payee.name ?? '');
  return Object.assign(initial(), { signer, location: { ...payee.location, zip: \`\${payee.name}\` }, ...(alone ? { tax: 'one' } : { tax: payee.name || '' }) });
};
`;

const LOST = `import * as React from 'react';
import { startQuery, type Todo } from './graphql';
const Current = React.createContext<any>(null);
export function InContext() { return <Current.Provider value={{ width: 1, first: startQuery().todos({ limit: 1 })[0] }} />; }
export function ByGetter() { const [first] = startQuery().todos({ limit: 1 }); return <Current.Provider value={{ width: 1, get: () => first }} />; }
export function ByReader() { return <Current.Provider value={{ width: 1, show: (todo: Todo) => { console.log(todo.text); } }} />; }
const holder: { first?: Todo } = {};
export function Assigned() { const [first] = startQuery().todos({ limit: 1 }); Object.assign(holder, { ...(first && { first }) }); return null; }
const Shared = React.createContext<{ first: Todo } | null>(null);
const page: { state?: unknown } = {};
export function FromContext() { Object.assign(page, { state: { shared: React.useContext(Shared) } }); return null; }
declare function useLoaded(): any;
export function FromHook() { Object.assign(page, { state: { loaded: useLoaded() } }); return null; }
declare function made(tag: string): (parts: TemplateStringsArray) => React.FC<any>;
const Box = made('div')\`padding: 0;\`;
type Named = { text: string };
export function Structural() { const row: Named = startQuery().todos({ limit: 1 })[0]!; return <Box options={{ row }} />; }
export function Inside() { const [first] = startQuery().todos({ limit: 1 }); const held: { row: Named } = { row: first! }; return <Box options={{ ...held }} />; }
export function Cast() { const first: unknown = startQuery().todos({ limit: 1 })[0]; return <Box options={{ first: first as string }} />; }
export function Reader() { const read = (todo: Todo) => todo.text; return <Box options={{ read }} />; }
export function Hidden({ row }: { row: { held?: unknown; style?: React.CSSProperties } }) { return <Box options={{ ...row }} />; }
export function InAny() { const first = startQuery().todos({ limit: 1 })[0]; const to: { held?: unknown; state?: any } = { state: first }; return <Box options={{ ...to }} />; }
export function Whole({ rows }: { rows: { first?: Todo } }) { return <Box options={{ ...rows }} />; }
export function Giver() { const first = startQuery().todos({ limit: 1 })[0]; return <i><Hidden row={{ held: first }} /><Whole rows={{ first }} /></i>; }
// Plain, though the type it is a member of above may hide data.
export function Styled({ style }: { style?: React.CSSProperties }) { return <Box options={{ ...style }} />; }
`;

/** Values for `limit` of a query guarded by what only its answer tells: each tests what it reads itself. */
const TESTED = {
  Ternary: 'range ? range.size : 5',
  Negated: '!range ? 5 : range.size',
  Loose: 'range != null ? range.size : 5',
  Strict: 'range === undefined ? 5 : range.size',
  And: '(range && range.size) || 5',
  Or: '!range || range.size > 9 ? 5 : range.size',
  Below: 'range?.page ? range.page.size : 5',
};
const UNTESTED = {
  Untested: 'range!.size',
  Other: 'other ? range!.size : 5',
  Swapped: 'range ? 5 : range!.size',
  OnlyNull: 'range !== null ? range!.size : 5',
};
const guarded = (name: string, limit: string, guard: string) =>
  `export function ${name}({ range, other }: Props) {
  const query = startQuery();
  const user = query.user({ id: '1' });
  ${guard}
}
`.replace('LIMIT', limit);
const EXIT =
  "if (user.__typename !== 'User') return null; return <p>{user.name}{query.todos({ limit: LIMIT }).length}</p>;";
const INSIDE = "return <p>{user.__typename === 'User' && query.todos({ limit: LIMIT }).length}</p>;";
const HEAD = `import { startQuery } from './graphql';
type Props = { range?: { size: number; page?: { size: number } }; other?: boolean };
`;

describe.each<BackendName>(['typescript', 'tsrs'])('valid programs on %s', (backend) => {
  let result: CheckResult;
  beforeAll(async () => {
    result = await checkProject(
      SDL,
      {
        'Plain.tsx': PLAIN,
        'Lost.tsx': LOST,
        'Tested.tsx':
          HEAD +
          Object.entries(TESTED)
            .map(([name, limit]) => guarded(name, limit, EXIT))
            .join(''),
        'Untested.tsx':
          HEAD +
          Object.entries(UNTESTED)
            .map(([name, limit]) => guarded(name, limit, EXIT))
            .join('') +
          guarded('Inside', 'range!.size', INSIDE),
      },
      backend,
    );
  }, compileLimit(8));
  const said = (module: string) =>
    result.diagnostics.filter((each) => each.file.endsWith(`/${module}`)).map((each) => `${each.line} ${each.code}`);

  it('plain values in a conditional spread, an untyped context and an object of the browser', () => {
    expect(said('Plain.tsx')).toEqual([]);
  });

  it('the same places given schema data stay errors', () => {
    expect(said('Lost.tsx').sort()).toEqual([
      '11 TACTIQL1007',
      '13 TACTIQL1007',
      // Handed to a component a library made: typed by some fields, cast to a string, taken by a function, below a type that says nothing.
      '17 TACTIQL1055',
      '18 TACTIQL1055',
      '19 TACTIQL1001',
      '19 TACTIQL1055',
      '20 TACTIQL1055',
      '22 TACTIQL1055',
      '22 TACTIQL1160',
      '23 TACTIQL1055',
      // (Data below a type that says nothing: where `Giver` puts it in, not at the component of `Hidden`.)
      '24 TACTIQL1007',
      '24 TACTIQL1007',
      '4 TACTIQL1160',
      '5 TACTIQL1160',
      '6 TACTIQL1160',
      '8 TACTIQL1007',
    ]);
  });

  it('an argument that tests what it reads needs no guard around it', () => {
    expect(said('Tested.tsx')).toEqual([]);
    expect(result.operations.filter((each) => each.name.startsWith('Tested_'))).toHaveLength(
      Object.keys(TESTED).length,
    );
  });

  it('one that does not is an error that says when it is safe', () => {
    const messages = result.diagnostics
      .filter((each) => each.file.endsWith('/Untested.tsx'))
      .map((each) => each.message);
    expect(messages).toHaveLength(Object.keys(UNTESTED).length + 1);
    expect(messages.filter((each) => each.includes(`"user.__typename !== 'User'" does not hold`))).toHaveLength(
      Object.keys(UNTESTED).length,
    );
    expect(messages.at(-1)).toContain(`"user.__typename === 'User'" holds`);
  });
});
