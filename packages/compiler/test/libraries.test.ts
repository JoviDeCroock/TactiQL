/**
 * Real libraries: the fixtures in `fixtures/libraries/src/libraries/` compile against the packages' own declarations
 * and React's (`@tanstack/react-table` is TanStack Table 9, `tanstack-table-v8` is 8, both pinned in this package's
 * devDependencies), not stand-ins. A stand-in's types can hide what the real ones carry: against the soundness
 * project's React stub, Table 8's `flexRender` takes `any`, and Table 9's rows are interfaces of each feature
 * intersected, which the stub had no way to show. Each exported function of a fixture starts its own query.
 */
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig, writeSchemaModule, type BackendName, type Diagnostic } from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'libraries');
const file = (name: string) => join(root, 'src', 'libraries', name);

it('type checks the fixtures against the real declarations', () => {
  writeSchemaModule(resolveConfig({ root, schema: 'schema.graphql' }));
  const tsc = join(import.meta.dirname, '../../../node_modules/typescript/bin/tsc');
  execFileSync(process.execPath, [tsc, '-p', join(root, 'tsconfig.json')], { stdio: 'inherit' });
}, compileLimit(4));

describe.each<BackendName>(['typescript', 'tsrs'])('real libraries on %s', (backend) => {
  let compiler: Compiler;

  beforeAll(async () => {
    writeSchemaModule(resolveConfig({ root, schema: 'schema.graphql' }));
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false }));
  }, compileLimit(3));
  afterAll(() => compiler.close());

  const compile = (name: string) => compiler.transform(file(name))!;
  const errors = (name: string) =>
    compile(name).diagnostics.filter((diagnostic: Diagnostic) => diagnostic.severity === 'error')
      .map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`);
  /**
   * The fields each exported function's query selects, its fragments' included, by function (`id` left out: a column's
   * `id` may select it).
   */
  const fields = (name: string) => {
    const prefix = name.replace(/\.tsx?$/, '');
    const documents = new Map(compile(name).operations.map((operation) => [operation.name, operation.document]));
    const exported = readFileSync(file(name), 'utf8').split('\n').flatMap((line) => /^export function (\w+)/.exec(line)?.[1] ?? []);
    return Object.fromEntries(exported.map((each) => [each, [...new Set(documents.get(`${prefix}_${each}Query`)!
      .replace(/^query \w+|fragment \w+ on \w+|\.\.\.\w+|__typename|todos?\([^)]*\)|todos?_\w+/g, '').match(/\b[a-z]\w*\b/g))].filter((field) => field !== 'id').sort()]));
  };

  it('selects what a column reads of a row through the table\'s own types, on TanStack Table 8 and 9', () => {
    // Was (stack/twentyeight40): a `cell` reading `info.row.original`, a header or footer reading the table's rows, a
    // display column, a function in `meta`, a filter or sort function selected nothing and said nothing on both.
    expect(fields('sweepV8.tsx')).toEqual({
      Header: ['text'], Footer: ['done'], ValueOfKey: ['text'], ObjectValue: ['author'], RowValueByString: ['done'], Display: ['done'],
      Meta: ['text'], FilterFn: ['done'], SortingFn: ['text'], RowId: [], SubRows: ['author', 'todos'],
    });
    // The value of an object column read in its cell, and rows given back as sub-rows: not followed, TACTIQL1001.
    expect(errors('sweepV8.tsx')).toEqual(['24:67 TACTIQL1001', '67:114 TACTIQL1001']);
    expect(fields('sweepV9.tsx')).toEqual({
      Header: ['text'], Footer: ['done'], ValueOfKey: ['text'], ObjectValue: ['author'], RowValueByString: ['done'], Display: ['done'],
      Meta: ['text'], FilterFn: ['done'], SortingFn: ['text'], RowId: [], SubRows: ['author', 'todos'],
    });
    // Columns a helper makes at module level (`column.columns([...])`, `column.display(...)`) are followed: no code hands
    // the helper data, so it holds none (was: taken for a list that keeps data, TACTIQL1001 local-list and TACTIQL1013).
    expect(errors('sweepV9.tsx')).toEqual(['26:82 TACTIQL1001', '69:78 TACTIQL1001']);
    expect(compile('sweepV8.tsx').operations.find((operation) => operation.name === 'sweepV8_RowIdQuery')!.document).toMatch(/\bid\b/);
  });

  it('selects the same for a table on either version, with the cell rendered by flexRender or <table.FlexRender>', () => {
    const v8 = fields('tableV8.tsx');
    expect(v8).toEqual({ FnColumn: ['done'], KeyColumn: ['text'], HelperKeys: ['done', 'text'], CellReads: ['text'], Legacy: ['text'], HelperFn: [] });
    expect(errors('tableV8.tsx')).toEqual(['50:46 TACTIQL1001']);
    expect(fields('tableV9.tsx')).toEqual({ ...v8, HelperFn: [] });
    // `<table.FlexRender cell={cell} />` renders what the table was given, whose columns are followed where it is made: no
    // diagnostic of its own (was TACTIQL1055, "may be any component").
    expect(errors('tableV9.tsx')).toEqual(['52:61 TACTIQL1001']);
  });

  it('follows the data handed to a Table 8 table in each form its `TData[]` makes an app write', () => {
    // Was: only the first table of a module's columns selected what they read (`[...todos]` here); the others nothing.
    expect(fields('dataV8.tsx')).toEqual({
      Spread: ['done', 'text'], Cast: ['done', 'text'], MemoSpread: ['done', 'text'], Sliced: ['done', 'text'], Plain: ['done', 'text'],
    });
    expect(errors('dataV8.tsx')).toEqual([]);
  });

  it('follows a component whose props are typed by React\'s types, not by an annotation on its parameter', () => {
    // The commonest ways to type a component: none was pinned, and the soundness project's React stub has no `FC`.
    expect(fields('componentTypes.tsx')).toEqual({
      FcDestructured: ['text'], FcWhole: ['text'], FunctionComponent: ['text'], ComponentTypeConst: ['text'], WithChildren: ['text'],
      AsFc: ['text'], SatisfiesFc: ['text'], ForwardRef: ['text'], ForwardRefWhole: ['text'], ForwardRefRender: ['text'],
      ForwardRefExotic: ['text'], MemoOfFc: ['text'], MemoOfForwardRef: ['text'], MemoTypeArgument: ['text'], DefaultExport: ['text'],
      HocTypeArgument: [],
    });
    // The higher-order component given its props by a type argument is not followed, and says so: where the props come
    // from (TACTIQL1018) and where the data is handed to it (TACTIQL1007).
    expect(errors('componentTypes.tsx')).toEqual(['35:40 TACTIQL1018', '114:23 TACTIQL1007']);
  });

  it('follows a function whose parameter is typed by what holds it: an interface with a call signature, an alias, overloads', () => {
    expect(fields('callTypes.ts')).toEqual({
      InterfaceCall: ['text'], GenericAlias: ['text'], InterfaceWithProperty: ['text'], Overloads: ['text'], Intersection: ['text'],
      ObjectTypeWithCall: ['text'], AsInterface: ['text'], SatisfiesInterface: ['text'], CallbackTypedByInterface: ['text'],
    });
    expect(errors('callTypes.ts')).toEqual([]);
  });
});
