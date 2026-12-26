/**
 * The columns a data grid is given in a shape its type leaves room for: a getter, a key the program works out, groups of
 * groups. Each key is selected, or said where only the running program knows it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { todos: [Todo!]! }
type Todo { id: ID! text: String! done: Boolean! }
`;
const GRID = `declare module 'grid' {
  export type Column<T> = { title?: string; field?: keyof T | (string & {}); render?: (value: unknown, row: T) => unknown; children?: Column<T>[] };
  export function Grid<T>(props: { rows: readonly T[]; columns: Column<T>[]; labels?: Record<string, string> }): React.JSX.Element;
}
`;
const grid = (columns: string, before = '', labels = '{}') => `
import type { ReactNode } from 'react';
import { Grid, type Column } from 'grid';
import { startQuery, type Todo } from './graphql';
declare const key: string;
declare const which: 'field' | 'title';
export type Kept = [ReactNode, Column<Todo>, typeof key, typeof which];
${before}
export const Page = () => <Grid rows={startQuery().todos} columns={${columns}} labels={${labels}} />;
`;
const nested = (depth: number, leaf: string): string =>
  depth ? `[{ title: 'group', children: ${nested(depth - 1, leaf)} }]` : leaf;
/** Both keys are selected and nothing is said. */
const SELECTED: Record<string, string> = {
  getter: grid("[{ field: 'text' }, { get field() { return 'done' as const; } }]"),
  getterOfTwo: grid("[{ get field() { if (key) return 'text' as const; return 'done' as const; } }]"),
  getterSpread: grid("[{ field: 'text' }, { ...{ get field() { return 'done' as const; } } }]"),
  keyOfLiterals: grid("[{ field: 'text' }, { [which]: 'done' }]"),
  keyWritten: grid("[{ field: 'text' }, { ['field']: 'done' }]"),
  otherRecord: grid("[{ field: 'text' }, { field: 'done' }]", '', "{ [key]: 'a label' }"),
};
/** What only the running program knows, or more groups than are looked into: said. */
const SAID: Record<string, string> = {
  computed: grid("[{ field: 'text' }, { [key]: 'done' }]"),
  computedBoth: grid("[{ field: 'text' }, { [key]: key }]"),
  getterUnknown: grid("[{ field: 'text' }, { get field() { return key; } }]"),
  deepUnknown: grid('make()', `const make = () => ${nested(3, "[{ field: 'text' as string }, { field: key }]")};`),
  deeperUnknown: grid('make()', `const make = () => ${nested(9, '[{ field: key }]')};`),
};

describe.each<BackendName>(['typescript', 'tsrs'])('the columns of a grid on %s', (backend) => {
  let result: CheckResult;
  beforeAll(async () => {
    const modules: Record<string, string> = { 'grid.d.ts': GRID };
    for (const [name, text] of Object.entries({ ...SELECTED, ...SAID })) modules[`${name}.tsx`] = text;
    result = await checkProject(SDL, modules, backend);
  }, compileLimit(6));
  const said = (cases: Record<string, string>) =>
    Object.fromEntries(
      Object.keys(cases).map((name) => [
        name,
        result.diagnostics.filter((each) => each.file.endsWith(`/${name}.tsx`)).length > 0,
      ]),
    );

  it('selects each key the source says, also from a getter and under a key of literals', () => {
    expect(said(SELECTED)).toEqual(Object.fromEntries(Object.keys(SELECTED).map((name) => [name, false])));
    for (const name of Object.keys(SELECTED)) {
      const document = result.operations.find((each) => each.file?.endsWith(`/${name}.tsx`))?.document;
      expect(document, name).toMatch(/\btext\b/);
      expect(document, name).toMatch(/\bdone\b/);
    }
  });

  it('says where a key is known only when the program runs, however deep', () => {
    expect(said(SAID)).toEqual(Object.fromEntries(Object.keys(SAID).map((name) => [name, true])));
  });
});
