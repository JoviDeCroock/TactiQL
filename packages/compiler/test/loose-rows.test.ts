/** Functions that get schema data as `any`: from a package given the rows beside them, or handed on by name as a parameter typed so. */
import { describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { checkProject } from './small-project.ts';
import type { BackendName } from '../src/index.ts';

const SDL = `type Query { todos(limit: Int!): [Todo!]! } type Todo { id: ID! text: String! done: Boolean! }`;

const TABLE = `import type { ReactNode } from 'react';
type Loose = (value: any, item: any) => any;
export function Table<T>(props: { data: readonly T[]; dataKey: keyof T; formatter: Loose }): ReactNode;
export function Plain<T>(props: { data: readonly T[]; formatter: Loose }): ReactNode;
export function Cells<T>(props: { data: readonly T[]; columns: { key: keyof T; render?: (row: any) => any }[] }): ReactNode;
export function Events<T>(props: { data: readonly T[]; dataKey: keyof T; onPick?: (event: { text: string }) => void; onAny?: (event: any) => void; cell?: (cell: { row: any; index: number }) => any }): ReactNode;
export function make<T>(options: { data: readonly T[]; dataKey: keyof T; formatter: Loose }): string;`;

/** Each case: what is declared before the component, and what it returns, `todos` being the data. */
type Case = readonly [before: string, returned: string];

const READ = '(value: any, item: any) => item.done';

/** What the function reads of the row is lost, so it has to be said. */
const packageLost: Readonly<Record<string, Case>> = {
  option: ['', `make({ data: todos, dataKey: 'text', formatter: ${READ} })`],
  prop: ['', `<Table data={todos} dataKey="text" formatter={${READ}} />`],
  byName: [
    'function shownRow(value: any, item: any) { return item.done; }',
    '<Table data={todos} dataKey="text" formatter={shownRow} />',
  ],
  column: ['', `<Cells data={todos} columns={[{ key: 'text', render: (row) => row.done }]} />`],
  columnsAbove: [
    `const cols: { key: 'text'; render(row: any): any }[] = [{ key: 'text', render(row) { return row.done; } }];`,
    '<Cells data={todos} columns={cols} />',
  ],
  member: ['', '<Events data={todos} dataKey="text" cell={(cell) => cell.row.done} />'],
  memberPattern: ['', '<Events data={todos} dataKey="text" cell={({ row: { done } }) => done} />'],
  throughConst: [
    '',
    '<Events data={todos} dataKey="text" onAny={(event) => { const { row } = event; const it = row; return it.done; }} />',
  ],
  handedOn: [
    'function DoneOf({ done }: { done: boolean }) { return done; }',
    `<Cells data={todos} columns={[{ key: 'text', render: (row) => DoneOf(row) }]} />`,
  ],
};

/** Typed as a row, or cast to what is read, the field is selected. */
const packageRead: Readonly<Record<string, Case>> = {
  memberTyped: [
    '',
    '<Events data={todos} dataKey="text" cell={(cell: { row: Todo; index: number }) => cell.row.done} />',
  ],
  patternTyped: ['', '<Events data={todos} dataKey="text" cell={({ row }: { row: Todo }) => row.done} />'],
  columnTyped: [
    `const typedCols: { key: 'text'; render(row: any): any }[] = [{ key: 'text', render: (row: Todo) => row.done }];`,
    '<Cells data={todos} columns={typedCols} />',
  ],
};

/** Reads nothing of the row that the query lacks. */
const packageQuiet: Readonly<Record<string, Case>> = {
  selectedByKey: ['', `<Cells data={todos} columns={[{ key: 'done', render: (row) => row.done }]} />`],
  event: [
    '',
    '<Events data={todos} dataKey="text" onAny={(event) => event.target.value} cell={(cell) => cell.index} />',
  ],
  ownType: ['', '<Events data={todos} dataKey="text" onPick={(event: any) => event.done} />'],
  id: ['', '<Events data={todos} dataKey="text" onAny={(event) => event.id} cell={(cell) => cell.row.id} />'],
};

const LIST = 'items: readonly Todo[]';

const handedLost: Readonly<Record<string, Case>> = {
  map: [
    `function mapAny(${LIST}, f: (item: any) => unknown) { return items.map(f).length; }`,
    'mapAny(todos, (a) => a.done)',
  ],
  sort: [
    `function sortAny(${LIST}, f: (a: any, b: any) => number) { return [...items].sort(f).length; }`,
    'sortAny(todos, (a, b) => a.done - b.done)',
  ],
  list: [
    `function listAny(${LIST}, f: (item: Todo, index: number, all: any) => unknown) { return items.map(f).length; }`,
    'listAny(todos, (a, i, all) => all[i].done)',
  ],
  anyFunction: [`function anyFn(${LIST}, f: any) { return items.map(f).length; }`, 'anyFn(todos, (a: any) => a.done)'],
  castFunction: [
    `function castFn(${LIST}, f: Function) { return items.map(f as any).length; }`,
    'castFn(todos, (a: any) => a.done)',
  ],
  castAway: [
    `function castAway(${LIST}, f: (item: Todo) => unknown) { return items.map(f as (item: any) => unknown).length; }`,
    'castAway(todos, (a) => a.done)',
  ],
  render: [
    `function ListAny(props: { ${LIST}; render: (item: any) => React.ReactNode }) { return <>{props.items.map(props.render)}</>; }`,
    '<ListAny items={todos} render={(a) => a.done} />',
  ],
};

const handedRead: Readonly<Record<string, Case>> = {
  typed: [
    `function mapTyped(${LIST}, f: (item: Todo) => unknown) { return items.map(f).length; }`,
    'mapTyped(todos, (a) => a.done)',
  ],
  indexAny: [
    `function mapIndex(${LIST}, f: (item: Todo, index: any) => unknown) { return items.map(f).length; }`,
    'mapIndex(todos, (a, i) => [a.done, i])',
  ],
};

const handedQuiet: Readonly<Record<string, Case>> = {
  noParameter: [
    `function mapNone(${LIST}, f: (item: any) => unknown) { return items.map(f).length; }`,
    'mapNone(todos, () => 1)',
  ],
  otherValues: [
    `function mapIds(${LIST}, f: (item: any) => unknown) { return items.map((item) => item.id).map(f).length; }`,
    'mapIds(todos, (a) => a.length)',
  ],
};

const ITEMS = 'items: readonly T[]';

/** The same in a function generic in the data, and in a generic component, which hands on its prop. */
const genericLost: Readonly<Record<string, Case>> = {
  map: [
    `function mapOf<T>(${ITEMS}, f: (item: any) => unknown) { return items.map(f).length; }`,
    'mapOf(todos, (a) => a.done)',
  ],
  sort: [
    `function sortOf<T>(${ITEMS}, f: (a: any, b: any) => number) { return items.toSorted(f).length; }`,
    'sortOf(todos, (a, b) => a.done - b.done)',
  ],
  list: [
    `function listOf<T>(${ITEMS}, f: (item: T, index: number, all: any) => unknown) { return items.map(f).length; }`,
    'listOf(todos, (a, i, all) => all[i].done)',
  ],
  anyFunction: [
    `function anyOf<T>(${ITEMS}, f: any) { return items.map(f).length; }`,
    'anyOf(todos, (a: any) => a.done)',
  ],
  castFunction: [
    `function castOf<T>(${ITEMS}, f: Function) { return items.map(f as any).length; }`,
    'castOf(todos, (a: any) => a.done)',
  ],
};
const componentLost: Readonly<Record<string, Case>> = {
  prop: [
    `function ListOf<T>({ items, render }: { ${ITEMS}; render: (item: any) => React.ReactNode }) { return <>{items.map(render)}</>; }`,
    '<ListOf items={todos} render={(a) => a.done} />',
  ],
  propsMember: [
    `function ListIn<T>(props: { ${ITEMS}; render: (item: any) => React.ReactNode }) { return <>{props.items.map(props.render)}</>; }`,
    '<ListIn items={todos} render={(a) => a.done} />',
  ],
};
const genericRead: Readonly<Record<string, Case>> = {
  sortTyped: [
    `function sortTypedOf<T>(${ITEMS}, f: (a: T, b: T) => number) { return items.toSorted(f).length; }`,
    'sortTypedOf(todos, (a, b) => (a.done === b.done ? 0 : 1))',
  ],
  propTyped: [
    `function ListTyped<T>({ items, render }: { ${ITEMS}; render: (item: T) => React.ReactNode }) { return <>{items.map(render)}</>; }`,
    '<ListTyped items={todos} render={(a) => a.done} />',
  ],
};
const genericQuiet: Readonly<Record<string, Case>> = {
  noFunction: [
    `function maybeOf<T>(${ITEMS}, f?: (item: any) => unknown) { return f ? items.map(f).length : 0; }`,
    'maybeOf(todos)',
  ],
  text: [`function textOf<T>(${ITEMS}) { return items.map(String).length; }`, 'textOf(todos)'],
};

async function check(cases: Readonly<Record<string, Case>>, backend: BackendName) {
  const modules: Record<string, string> = {
    '../node_modules/table/package.json': '{"name":"table","types":"index.d.ts"}',
    '../node_modules/table/index.d.ts': TABLE,
  };
  for (const [name, [before, returned]] of Object.entries(cases)) {
    modules[`${name}.tsx`] =
      `import * as React from 'react';\nimport { Cells, Events, Plain, Table, make } from 'table';\n` +
      `import { startQuery, type Todo } from './graphql';\n${before && `export ${before}`}\n` +
      `export function Page_${name}() { const todos = startQuery().todos({ limit: 1 }); return ${returned}; }\n`;
  }
  const result = await checkProject(SDL, modules, backend);
  return Object.fromEntries(
    Object.keys(cases).map((name) => [
      name,
      {
        codes: result.diagnostics.filter((each) => each.file.endsWith(`/${name}.tsx`)).map((each) => each.code),
        reads: result.operations.some((each) => each.name.startsWith(`${name}_`) && /\bdone\b/.test(each.document)),
      },
    ]),
  );
}

const all = (cases: Readonly<Record<string, Case>>, said: { codes: string[]; reads: boolean }) =>
  Object.fromEntries(Object.keys(cases).map((name) => [name, said]));

describe.each<BackendName>(['typescript', 'tsrs'])('a function that gets the data as any (%s)', (backend) => {
  it(
    'is an error where a package given the rows calls it with a value typed any, and it reads a field',
    async () => {
      const { selectedByKey, ...quiet } = packageQuiet;
      expect(await check({ ...packageLost, ...packageRead, ...packageQuiet }, backend)).toEqual({
        ...all(packageLost, { codes: ['TACTIQL1352'], reads: false }),
        ...all(packageRead, { codes: [], reads: true }),
        ...all(quiet, { codes: [], reads: false }),
        ...all({ selectedByKey: selectedByKey! }, { codes: [], reads: true }),
      });
    },
    compileLimit(5),
  );

  it(
    'is an error where a parameter typed so is handed on by name',
    async () => {
      expect(await check({ ...handedLost, ...handedRead, ...handedQuiet }, backend)).toEqual({
        ...all(handedLost, { codes: ['TACTIQL1160'], reads: false }),
        ...all(handedRead, { codes: [], reads: true }),
        ...all(handedQuiet, { codes: [], reads: false }),
      });
    },
    compileLimit(5),
  );

  it(
    'is an error in a function or component generic in the data too',
    async () => {
      expect(await check({ ...genericLost, ...componentLost, ...genericRead, ...genericQuiet }, backend)).toEqual({
        ...all(genericLost, { codes: ['TACTIQL1007'], reads: false }),
        ...all(componentLost, { codes: ['TACTIQL1352'], reads: false }),
        ...all(genericRead, { codes: [], reads: true }),
        ...all(genericQuiet, { codes: [], reads: false }),
      });
    },
    compileLimit(5),
  );
});
