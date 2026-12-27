/** A library's columns with their functions written as methods (`{ cell(info) { ... } }`): each comes to what the same column with an arrow does. */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '../src/index.ts';
import { outcomesOf, type Program } from './small-programs.ts';

const GRID = "import { useTable, Grid, type Column } from 'grid';\n";
/** What a cell does with `info`, and what the page comes to (in an element, where that differs). */
const CELLS: Record<string, [body: string, comes: string, inElement?: string]> = {
  'a field': ['return info.row.original.text;', 'list{text}'],
  'two fields, one through a const': [
    "const { row } = info; return row.original.text + (row.original.author?.name ?? '');",
    'list{author{name} text}',
  ],
  'the row as JSON': ['return JSON.stringify(info.row.original);', 'TACTIQL1001 TACTIQL1351', 'TACTIQL1351'],
  'the row cast to any': ['return (info.row.original as any).text;', 'TACTIQL1001 TACTIQL1160', 'TACTIQL1160'],
};
/** Where the columns are written. */
const PLACES: Record<string, (columns: string) => Omit<Program, 'comes'>> = {
  'in the call': (columns) => ({
    before: GRID,
    body: `const table = useTable({ data: list, columns: ${columns} }); return <>{table.render()}</>;`,
  }),
  'in a const of the module': (columns) => ({
    before: `${GRID}const columns: Column<Todo>[] = ${columns};`,
    body: 'const table = useTable({ data: list, columns }); return <>{table.render()}</>;',
  }),
  'in an element': (columns) => ({ before: GRID, body: `return <Grid data={list} columns={${columns}} />;` }),
};
const FORMS: Record<string, (body: string) => string> = {
  'a method': (body) => `[{ header: 'x', cell(info) { ${body} } }]`,
  'an arrow': (body) => `[{ header: 'x', cell: (info) => { ${body} } }]`,
};
const PROGRAMS: Record<string, Program> = {
  'a method beside another': {
    ...PLACES['in the call']!(
      "[{ header: 'x', cell(info) { return info.row.original.text; }, accessorFn(row) { return row.done; } }]",
    ),
    comes: 'list{done text}',
  },
};
for (const [cell, [body, comes, inElement = comes]] of Object.entries(CELLS)) {
  for (const [place, at] of Object.entries(PLACES)) {
    for (const [form, write] of Object.entries(FORMS))
      PROGRAMS[`${cell}: ${form} ${place}`] = {
        ...at(write(body)),
        comes: place === 'in an element' ? inElement : comes,
      };
  }
}

describe.each<BackendName>(['typescript', 'tsrs'])('columns with methods, on %s', (backend) => {
  let outcomes: Map<string, string>;
  beforeAll(async () => {
    outcomes = await outcomesOf(PROGRAMS, backend);
  }, compileLimit(6));

  it.each(Object.entries(PROGRAMS))('%s', (name, { comes }) => {
    expect(outcomes.get(name)).toBe(comes);
  });
});
