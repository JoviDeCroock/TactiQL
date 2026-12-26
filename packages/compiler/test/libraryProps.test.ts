/**
 * A function or a component handed to a library's element that shows rows (`<Tooltip formatter={(value, item) => ...} />`):
 * one that reads into the row it is called with is said, however the row gets to the read, and one that only shows, compares
 * or converts what it is given is not.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { todos: [Todo!]! }
type Todo { id: ID! text: String! done: Boolean! }
`;
/** Its `dot` is called with an object that names the row after more members than the DOM's attributes are looked at. */
const CHART = `declare module 'chart' {
  import { Component, type ReactNode } from 'react';
  type Many = { ${Array.from({ length: 60 }, (_, index) => `a${index}?: number`).join('; ')} };
  export type DotProps = Many & { payload?: any };
  type Dot = ((props: DotProps) => ReactNode) | ReactNode;
  export function Chart<T>(props: { data?: readonly T[]; children?: ReactNode }): React.JSX.Element;
  export class Line extends Component<{ dataKey?: string; dot?: Dot }> {}
  export class Tooltip extends Component<{ formatter?: (value: any, name: string, item: any) => ReactNode }> {}
}
`;
const page = (tooltip: string, before = '', child = `<Tooltip formatter={(value, name, item) => ${tooltip}} />`) => `
import { type ReactNode } from 'react';
import { Chart, Line, Tooltip, type DotProps } from 'chart';
import { startQuery } from './graphql';
let last: any;
${before}
export const Page = () => <Chart data={startQuery().todos}><Line dataKey="text" />${child}</Chart>;
export const kept = (node: ReactNode, dot: DotProps) => [node, dot, last];
`;
const READ: Record<string, string> = {
  byDefault: page("(item.payload ?? {}).done ? 'yes' : 'no'"),
  byOr: page("(item || {}).done ? 'yes' : 'no'"),
  byAnd: page("(name && item).done ? 'yes' : 'no'"),
  chosen: page("(name ? item : {}).done ? 'yes' : 'no'"),
  afterComma: page("(name, item).done ? 'yes' : 'no'"),
  destructured: page("{ const { done } = item ?? {}; return done ? 'yes' : 'no'; }"),
  assigned: page("{ let row: any; row = item; return row.done ? 'yes' : 'no'; }"),
  assignedPattern: page("{ let done: any; ({ done } = item); return done ? 'yes' : 'no'; }"),
  assignedOutside: page("{ last = item; return ''; }"),
  copied: page("{ const row = item as { done: boolean }; return row.done ? 'yes' : 'no'; }"),
  copiedTwice: page("{ const row = item ?? value; const own = row; return own.done ? 'yes' : 'no'; }"),
  inObject: page("{ const all = { item }; return all.item.done ? 'yes' : 'no'; }"),
  inInner: page("{ const get = () => { return item; }; return get().done ? 'yes' : 'no'; }"),
  asked: page("'done' in item ? 'yes' : 'no'"),
  ownNumber: page('Number(item)', "const Number = (row: any) => (row.done ? 'yes' : 'no');"),
  lateMember: page('', '', "<Line dot={({ payload }: DotProps) => (payload?.done ? 'yes' : 'no')} />"),
  lateMemberOfComponent: page(
    '',
    "function Dot(props: DotProps) { const { payload } = props; return <b>{payload?.done ? 'yes' : 'no'}</b>; }",
    '<Line dot={<Dot />} />',
  ),
};
const SHOWN: Record<string, string> = {
  byDefault: page("item ?? '-'"),
  inElement: page("<b>{value ?? '-'}</b>"),
  inFragment: page('<>{value}</>'),
  kept: page('{ const amount = value ?? 0; return amount.toFixed(2); }'),
  assigned: page("{ let shown = ''; shown = value ?? ''; return `${shown}`; }"),
  tested: page("item && value > 2 ? 'yes' : 'no'"),
  converted: page("{ const amount = Number(value || 0); return Boolean(item) && String(value ?? '') + amount; }"),
};

describe.each<BackendName>(['typescript', 'tsrs'])('what a library calls with a row on %s', (backend) => {
  let result: CheckResult;
  beforeAll(async () => {
    const modules: Record<string, string> = { 'chart.d.ts': CHART };
    for (const [name, text] of Object.entries(READ)) modules[`read-${name}.tsx`] = text;
    for (const [name, text] of Object.entries(SHOWN)) modules[`shown-${name}.tsx`] = text;
    result = await checkProject(SDL, modules, backend);
  }, compileLimit(8));
  const said = (kind: string, cases: Record<string, string>) =>
    Object.fromEntries(
      Object.keys(cases).map((name) => [
        name,
        result.diagnostics.filter((each) => each.file.endsWith(`/${kind}-${name}.tsx`)).map((each) => each.code),
      ]),
    );

  it('is an error where the function or the component reads into the row', () => {
    expect(said('read', READ)).toEqual(Object.fromEntries(Object.keys(READ).map((name) => [name, ['TACTIQL1352']])));
  });

  it('says nothing where the value is shown, compared or converted, and selects the key', () => {
    expect(said('shown', SHOWN)).toEqual(Object.fromEntries(Object.keys(SHOWN).map((name) => [name, []])));
    for (const name of Object.keys(SHOWN))
      expect(result.operations.find((each) => each.file?.endsWith(`/shown-${name}.tsx`))?.document, name).toMatch(
        /\btext\b/,
      );
  });
});
