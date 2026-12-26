/**
 * Real libraries: the fixtures in `fixtures/libraries/src/libraries/` compile against the packages' own declarations
 * and React's (`@tanstack/react-table` is TanStack Table 9, `tanstack-table-v8` is 8, both pinned in this package's
 * devDependencies), not stand-ins. A stand-in's types can hide what the real ones carry: against the React stub the
 * soundness project had, Table 8's `flexRender` took `any`, and Table 9's rows are interfaces of each feature
 * intersected, which the stub had no way to show. Each exported function of a fixture starts its own query.
 */
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { runtimeStub } from './projectRuntime.ts';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  BuildSession,
  Compiler,
  resolveConfig,
  writeSchemaModule,
  type BackendName,
  type Diagnostic,
} from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'libraries');
const file = (name: string) => join(root, 'src', 'libraries', name);

it(
  'type checks the fixtures against the real declarations',
  () => {
    writeSchemaModule(resolveConfig({ root, schema: 'schema.graphql' }));
    const tsc = join(import.meta.dirname, '../../../node_modules/typescript/bin/tsc');
    execFileSync(process.execPath, [tsc, '-p', join(root, 'tsconfig.json')], { stdio: 'inherit' });
  },
  compileLimit(4),
);

describe.each<BackendName>(['typescript', 'tsrs'])('real libraries on %s', (backend) => {
  let compiler: Compiler;

  beforeAll(async () => {
    writeSchemaModule(resolveConfig({ root, schema: 'schema.graphql' }));
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false }));
  }, compileLimit(3));
  afterAll(() => compiler.close());

  const compile = (name: string) => compiler.transform(file(name))!;
  const errors = (name: string) =>
    compile(name)
      .diagnostics.filter((diagnostic: Diagnostic) => diagnostic.severity === 'error')
      .map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`);
  /**
   * The fields each exported function's query selects, its fragments' included, by function (`id` left out: a column's
   * `id` may select it).
   */
  const fields = (name: string) => {
    const prefix = name.replace(/\.tsx?$/, '');
    const documents = new Map(compile(name).operations.map((operation) => [operation.name, operation.document]));
    const exported = readFileSync(file(name), 'utf8')
      .split('\n')
      .flatMap((line) => /^export function (\w+)/.exec(line)?.[1] ?? []);
    return Object.fromEntries(
      exported.map((each) => [
        each,
        [
          ...new Set(
            documents
              .get(`${prefix}_${each}Query`)!
              .replace(/^query \w+|fragment \w+ on \w+|\.\.\.\w+|__typename|todos?\([^)]*\)|todos?_\w+/g, '')
              .match(/\b[a-z]\w*\b/g),
          ),
        ]
          .filter((field) => field !== 'id')
          .sort(),
      ]),
    );
  };

  it("selects what a column reads of a row through the table's own types, on TanStack Table 8 and 9", () => {
    // Was (stack/twentyeight40): a `cell` reading `info.row.original`, a header or footer reading the table's rows, a
    // display column, a function in `meta`, a filter or sort function selected nothing and said nothing on both.
    expect(fields('sweepV8.tsx')).toEqual({
      Header: ['text'],
      Footer: ['done'],
      ValueOfKey: ['text'],
      ObjectValue: ['author'],
      RowValueByString: ['done'],
      Display: ['done'],
      Meta: ['text'],
      FilterFn: ['done'],
      SortingFn: ['text'],
      RowId: [],
      SubRows: ['author', 'todos'],
    });
    // The value of an object column read in its cell, and rows given back as sub-rows: not followed, TACTIQL1001.
    expect(errors('sweepV8.tsx')).toEqual(['24:67 TACTIQL1001', '67:114 TACTIQL1001']);
    expect(fields('sweepV9.tsx')).toEqual({
      Header: ['text'],
      Footer: ['done'],
      ValueOfKey: ['text'],
      ObjectValue: ['author'],
      RowValueByString: ['done'],
      Display: ['done'],
      Meta: ['text'],
      FilterFn: ['done'],
      SortingFn: ['text'],
      RowId: [],
      SubRows: ['author', 'todos'],
    });
    // Columns a helper makes at module level (`column.columns([...])`, `column.display(...)`) are followed: no code hands
    // the helper data, so it holds none (was: taken for a list that keeps data, TACTIQL1001 local-list and TACTIQL1013).
    expect(errors('sweepV9.tsx')).toEqual(['26:82 TACTIQL1001', '69:78 TACTIQL1001']);
    expect(
      compile('sweepV8.tsx').operations.find((operation) => operation.name === 'sweepV8_RowIdQuery')!.document,
    ).toMatch(/\bid\b/);
  });

  it('selects the same for a table on either version, with the cell rendered by flexRender or <table.FlexRender>', () => {
    const v8 = fields('tableV8.tsx');
    // Columns chosen with `?:` between two lists of the module: each followed (was: TACTIQL1352 and TACTIQL1001 local-list,
    // whose advice, a const of this module or a list made in the function, the code already followed).
    expect(v8).toEqual({
      FnColumn: ['done'],
      KeyColumn: ['text'],
      HelperKeys: ['done', 'text'],
      CellReads: ['text'],
      Legacy: ['text'],
      HelperFn: [],
      ChosenColumns: ['done', 'text'],
    });
    expect(errors('tableV8.tsx')).toEqual(['50:46 TACTIQL1001']);
    expect(fields('tableV9.tsx')).toEqual({ ...v8, HelperFn: [] });
    // `<table.FlexRender cell={cell} />` renders what the table was given, whose columns are followed where it is made: no
    // diagnostic of its own (was TACTIQL1055, "may be any component").
    expect(errors('tableV9.tsx')).toEqual(['52:61 TACTIQL1001']);
  });

  it("selects what the columns written as objects in Table 9's column helper name and read, also in a group's columns", () => {
    // Was: `helper.columns([{ accessorKey: 'author.name' }])` selected nothing for the key and said nothing (the helper's
    // array was walked with no declared type, so no member of it was a key position), and a group's object was taken for a
    // key; past the walk's depth (a helper's columns in a group in a helper's) nothing was looked at.
    expect(fields('helperColumnsV9.tsx')).toEqual({
      NestedKey: ['author', 'name'],
      KeyAndCell: ['tags', 'text'],
      Filtered: ['done'],
      Grouped: ['tags'],
      Deep: ['author', 'done', 'name'],
      Misspelt: [],
    });
    expect(errors('helperColumnsV9.tsx')).toEqual(['48:49 TACTIQL1019']);
  });

  it(
    "ties no type parameter of a helper's method to the rows, even one named as the helper's own",
    async () => {
      // A package's helper whose method takes columns of the caller's rows under its own `TRow`, shadowing the helper's:
      // a key there names a field of those rows, not of the data the helper was made for (was: `text` selected on Todo,
      // nothing said).
      const at = mkdtempSync(join(tmpdir(), 'tactiql-shadow-'));
      try {
        mkdirSync(join(at, 'src'));
        mkdirSync(join(at, 'node_modules', 'shadow-helper'), { recursive: true });
        copyFileSync(runtimeStub, join(at, 'src', 'runtime.d.ts'));
        for (const name of ['schema.graphql', 'tsconfig.json'])
          copyFileSync(join(import.meta.dirname, 'fixtures', 'app', name), join(at, name));
        writeFileSync(
          join(at, 'node_modules', 'shadow-helper', 'package.json'),
          JSON.stringify({ name: 'shadow-helper', types: 'index.d.ts' }),
        );
        writeFileSync(
          join(at, 'node_modules', 'shadow-helper', 'index.d.ts'),
          'type Column<TRow> = { key: keyof TRow & string };\n' +
            'export interface Helper<TRow> {\n  columns<TRow>(columns: ReadonlyArray<Column<TRow>>): ReadonlyArray<Column<TRow>>;\n}\n' +
            'export declare function createHelper<TRow>(): Helper<TRow>;\n' +
            'export declare function useGrid<TRow>(options: { rows: readonly TRow[]; columns: ReadonlyArray<unknown> }): number;\n',
        );
        writeFileSync(
          join(at, 'src', 'Page.ts'),
          "import { createHelper, useGrid } from 'shadow-helper';\nimport { startQuery, type Todo } from './graphql';\n" +
            "const helper = createHelper<Todo>();\nconst columns = helper.columns<{ text: string }>([{ key: 'text' }]);\n" +
            'export function page() {\n  return useGrid({ rows: startQuery().todos({ limit: 2 }), columns });\n}\n',
        );
        const shadowed = await Compiler.create(
          resolveConfig({ root: at, schema: 'schema.graphql', backend, keyFields: false }),
        );
        try {
          const result = shadowed.transform(join(at, 'src', 'Page.ts'))!;
          expect(result.operations[0]!.document).not.toMatch(/\btext\b/);
          expect(
            result.diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`),
          ).toEqual(['6:26 TACTIQL1352']);
        } finally {
          shadowed.close();
        }
      } finally {
        rmSync(at, { recursive: true, force: true });
      }
    },
    compileLimit(2),
  );

  it(
    "says the data handed to a form hook whose result is asked for a value by a name typed string (formik's getFieldProps)",
    async () => {
      // formik's `useFormik({ initialValues: todo })` gives back `getFieldProps(name: string)`, whose `value` is the value of
      // that name (was: nothing said, `text` missing at run time). Asked as the call gives it, held, or destructured; not a
      // member that takes a name and gives no value of it back (`setFieldValue`, `getFieldHelpers`), nor `values`, followed.
      const at = mkdtempSync(join(tmpdir(), 'tactiql-form-kit-'));
      try {
        mkdirSync(join(at, 'src'));
        mkdirSync(join(at, 'node_modules', 'form-kit'), { recursive: true });
        copyFileSync(runtimeStub, join(at, 'src', 'runtime.d.ts'));
        for (const name of ['schema.graphql', 'tsconfig.json'])
          copyFileSync(join(import.meta.dirname, 'fixtures', 'app', name), join(at, name));
        writeFileSync(
          join(at, 'node_modules', 'form-kit', 'package.json'),
          JSON.stringify({ name: 'form-kit', types: 'index.d.ts' }),
        );
        writeFileSync(
          join(at, 'node_modules', 'form-kit', 'index.d.ts'),
          'export interface FieldInputProps<Value> { value: Value; name: string }\n' +
            'export interface FieldMetaProps<Value> { value: Value; touched: boolean }\n' +
            'export interface FieldHelperProps<Value> { setValue(value: Value): void }\n' +
            'export declare function useForm<Values>(config: { initialValues: Values; onSubmit(values: Values): void }): {\n' +
            '  values: Values;\n  getFieldProps: (name: string) => FieldInputProps<any>;\n  getFieldMeta: <Value>(name: string) => FieldMetaProps<Value>;\n' +
            '  getFieldHelpers: (name: string) => FieldHelperProps<any>;\n  setFieldValue: (field: string, value: any) => Promise<void>;\n};\n',
        );
        writeFileSync(
          join(at, 'src', 'Page.ts'),
          "import { useForm } from 'form-kit';\nimport { startQuery } from './graphql';\n" +
            'export function held() {\n  const todo = startQuery().todos({ limit: 1 })[0]!;\n' +
            "  const form = useForm({ initialValues: todo, onSubmit() {} });\n  return form.getFieldProps('text').value;\n}\n" +
            'export function chained() {\n  const todo = startQuery().todos({ limit: 1 })[0]!;\n' +
            "  return useForm({ initialValues: todo, onSubmit() {} }).getFieldMeta<boolean>('done').value;\n}\n" +
            'export function destructured(name: string) {\n  const todo = startQuery().todos({ limit: 1 })[0]!;\n' +
            '  const { getFieldProps } = useForm({ initialValues: todo, onSubmit() {} });\n  return getFieldProps(name).value;\n}\n' +
            'export function quiet() {\n  const todo = startQuery().todos({ limit: 1 })[0]!;\n' +
            "  const form = useForm({ initialValues: todo, onSubmit() {} });\n  void form.setFieldValue('done', true);\n" +
            "  form.getFieldHelpers('done').setValue(false);\n  return form.values.text;\n}\n",
        );
        const forms = await Compiler.create(
          resolveConfig({ root: at, schema: 'schema.graphql', backend, keyFields: false }),
        );
        try {
          const result = forms.transform(join(at, 'src', 'Page.ts'))!;
          expect(
            result.diagnostics.map(
              (diagnostic) =>
                `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.related?.map((each) => `${each.line}:${each.column}`).join(' ')}`,
            ),
          ).toEqual(['5:41 TACTIQL1352 6:10', '10:35 TACTIQL1352 10:10', '14:54 TACTIQL1352 15:10']);
          expect(result.operations.find((operation) => operation.name.includes('quiet'))!.document).toMatch(/\btext\b/);
        } finally {
          forms.close();
        }
      } finally {
        rmSync(at, { recursive: true, force: true });
      }
    },
    compileLimit(2),
  );

  it('follows the data handed to a Table 8 table in each form its `TData[]` makes an app write', () => {
    // Was: only the first table of a module's columns selected what they read (`[...todos]` here); the others nothing.
    expect(fields('dataV8.tsx')).toEqual({
      Spread: ['done', 'text'],
      Cast: ['done', 'text'],
      MemoSpread: ['done', 'text'],
      Sliced: ['done', 'text'],
      Plain: ['done', 'text'],
    });
    expect(errors('dataV8.tsx')).toEqual([]);
  });

  it("follows a component whose props are typed by React's types, not by an annotation on its parameter", () => {
    // The commonest ways to type a component: none was pinned, and the soundness project's React stub had no `FC`.
    expect(fields('componentTypes.tsx')).toEqual({
      FcDestructured: ['text'],
      FcWhole: ['text'],
      FunctionComponent: ['text'],
      ComponentTypeConst: ['text'],
      WithChildren: ['text'],
      AsFc: ['text'],
      SatisfiesFc: ['text'],
      ForwardRef: ['text'],
      ForwardRefWhole: ['text'],
      ForwardRefRender: ['text'],
      ForwardRefExotic: ['text'],
      MemoOfFc: ['text'],
      MemoOfForwardRef: ['text'],
      MemoTypeArgument: ['text'],
      DefaultExport: ['text'],
      HocTypeArgument: [],
    });
    // The higher-order component given its props by a type argument is not followed, and says so: where the props come
    // from (TACTIQL1018) and where the data is handed to it (TACTIQL1007).
    expect(errors('componentTypes.tsx')).toEqual(['35:40 TACTIQL1018', '114:23 TACTIQL1007']);
  });

  it('follows a function whose parameter is typed by what holds it: an interface with a call signature, an alias, overloads', () => {
    expect(fields('callTypes.ts')).toEqual({
      InterfaceCall: ['text'],
      GenericAlias: ['text'],
      InterfaceWithProperty: ['text'],
      Overloads: ['text'],
      Intersection: ['text'],
      ObjectTypeWithCall: ['text'],
      AsInterface: ['text'],
      SatisfiesInterface: ['text'],
      CallbackTypedByInterface: ['text'],
    });
    expect(errors('callTypes.ts')).toEqual([]);
  });

  it('selects the fields a react-hook-form form names by their paths, and what it gives back as it is read', () => {
    // Was: TACTIQL1352 at the data given to useForm in each, with every field the type nests selected for defaultValues,
    // none for values or reset, and TACTIQL1001 where getValues(name) and handleSubmit's values are read.
    expect(fields('forms.tsx')).toEqual({
      Defaults: ['author', 'name', 'text'],
      Values: ['done'],
      TwoQueries: ['text'],
      Reset: ['text'],
      SetValues: ['done'],
      Keys: ['author', 'done', 'name', 'tags', 'text'],
      Deps: ['done', 'text'],
      TemplateKey: ['tags'],
      RuntimeKey: [],
      GetValues: ['done', 'text'],
      GetValuesAt: ['author', 'name'],
      Submit: ['author', 'name'],
      WatchCallback: ['done'],
      Subscribe: ['text'],
      Validate: ['done', 'text'],
      DefaultsBack: ['tags'],
      ErrorsOnly: ['done'],
      Hooks: ['done', 'tags', 'text'],
      ControllerRender: ['done'],
      FieldArray: ['author', 'text', 'todos'],
      NamedSubmit: ['done', 'text'],
      ConstSubmit: ['author', 'done', 'name'],
      SetValueAt: ['author', 'name'],
      AddedMember: ['name', 'text', 'viewer'],
      AddedInConst: ['done', 'name', 'viewer'],
      AddedBelow: ['name', 'text', 'viewer'],
      CastKey: [],
      ConstOfConsts: ['text'],
      FiveConditions: ['author', 'done', 'name', 'text'],
      TooManyConsts: [],
    });
    // A values object made of two queries' data: each path selects on the data that has that field (the viewer's is a
    // query of its own).
    const two = compile('forms.tsx')
      .operations.filter((operation) => operation.name.startsWith('forms_TwoQueriesQuery'))
      .map((operation) => operation.document);
    expect(two.find((document) => document.includes('todos('))).toMatch(/\btext\b/);
    expect(two.find((document) => document.includes('todos('))).not.toMatch(/\bname\b/);
    expect(two.find((document) => document.includes('viewer'))).toMatch(/\bname\b/);
    expect(two.find((document) => document.includes('viewer'))).not.toMatch(/\btext\b/);
    // A path known only when the program runs.
    expect(errors('forms.tsx')).toEqual(['80:30 TACTIQL1013', '214:20 TACTIQL1013', '235:20 TACTIQL1013']);
  });

  it('says where a react-hook-form form or its values go out of sight, at the data given to useForm', () => {
    // (A function of the app given the form's methods, TACTIQL1055, and the resolver handing its values back, TACTIQL1013,
    // are said where they are as before.)
    expect(errors('formsOut.tsx')).toEqual([
      '14:44 TACTIQL1352',
      '23:49 TACTIQL1352',
      '33:41 TACTIQL1352',
      '33:16 TACTIQL1055',
      '38:35 TACTIQL1352',
      '49:41 TACTIQL1352',
      '56:67 TACTIQL1352',
      '67:63 TACTIQL1352',
      '74:63 TACTIQL1352',
      '19:19 TACTIQL1013',
    ]);
    const said = (line: number) =>
      compile('formsOut.tsx').diagnostics.find((diagnostic) => diagnostic.line === line)!.message;
    expect(said(14)).toContain(
      'Cannot tell which fields "useForm" reads on "todo": the form it makes goes to "FormProvider", where the compiler ' +
        'does not follow it, so a field read there would be missing at run time.',
    );
    expect(said(23)).toContain(
      'Cannot tell which fields "useForm" reads on "todo": the form gives its values to its resolver "resolver", ' +
        'which may read any field of them where the compiler does not follow it, so a field read there would be missing at run time.',
    );
    expect(said(33)).toContain('the form it makes goes to "PassedFields"');
    expect(said(38)).toContain('the form it makes is returned from "useTodoForm"');
    expect(said(49)).toContain('the form it makes goes to "useRef"');
    expect(said(67)).toContain('the form gives its values to "shared", where the compiler does not follow them');
    expect(said(74)).toContain('the form gives its values to "onSave", where the compiler does not follow them');
    expect(said(56)).toContain(
      '"todo" is given to the form by the function at "defaultValues", whose result the compiler does not follow there',
    );
  });

  it("says what a react-hook-form hook is given when the module calls it by the app's own name and imports no package", () => {
    // The form rule runs only in a module that imports a package (it costs every other module checker requests), so
    // useForm re-exported by an app module is not followed as a form here: the data it is given is said, as before the rule.
    expect(errors('formsWrapped.tsx')).toEqual(['9:52 TACTIQL1352', '16:25 TACTIQL1352']);
    expect(compile('formsWrapped.tsx').diagnostics.find((diagnostic) => diagnostic.line === 9)!.message).toContain(
      'Cannot tell which fields "useAppForm" reads on "todo"',
    );
  });

  it(
    "follows the form of a monorepo's own package that depends on react-hook-form, reached by name, a relative path or a `paths` alias",
    async () => {
      // The form rule asks of a module where one of its imports may lead to react-hook-form or a package depending on it
      // (`formImports`): a relative path, by the package.json nearest the path it names; an alias of `paths`, which only the
      // tsconfig resolves, wherever a package of the set lies outside node_modules other than the module's own. A relative
      // import of the module's own package opens nothing (see formsWrapped.tsx).
      const installed = join(import.meta.dirname, '..', 'node_modules');
      const at = mkdtempSync(join(tmpdir(), 'tactiql-forms-'));
      try {
        const web = join(at, 'apps', 'web');
        mkdirSync(join(web, 'src'), { recursive: true });
        mkdirSync(join(at, 'node_modules', '@types'), { recursive: true });
        mkdirSync(join(at, 'node_modules', '@acme'), { recursive: true });
        mkdirSync(join(at, 'packages', 'forms'), { recursive: true });
        symlinkSync(join(installed, '@types', 'react'), join(at, 'node_modules', '@types', 'react'));
        symlinkSync(join(installed, 'react-hook-form'), join(at, 'node_modules', 'react-hook-form'));
        // The workspace's form package, linked as a package manager links it.
        writeFileSync(
          join(at, 'packages', 'forms', 'package.json'),
          JSON.stringify({ name: '@acme/forms', types: 'index.d.ts', dependencies: { 'react-hook-form': '*' } }),
        );
        writeFileSync(
          join(at, 'packages', 'forms', 'index.d.ts'),
          "export { useForm as useAcmeForm } from 'react-hook-form';\n",
        );
        symlinkSync(join(at, 'packages', 'forms'), join(at, 'node_modules', '@acme', 'forms'), 'dir');
        writeFileSync(
          join(web, 'package.json'),
          JSON.stringify({ name: 'web', dependencies: { '@acme/forms': '*', 'react-hook-form': '*' } }),
        );
        copyFileSync(runtimeStub, join(web, 'src', 'runtime.d.ts'));
        copyFileSync(join(import.meta.dirname, 'fixtures', 'app', 'schema.graphql'), join(web, 'schema.graphql'));
        const tsconfig = JSON.parse(
          readFileSync(join(import.meta.dirname, 'fixtures', 'app', 'tsconfig.json'), 'utf8'),
        ) as { compilerOptions: Record<string, unknown> };
        tsconfig.compilerOptions.paths = { '~forms': ['../../packages/forms/index.d.ts'] };
        writeFileSync(join(web, 'tsconfig.json'), JSON.stringify(tsconfig));
        const body =
          `import { startQuery } from './graphql';\nexport function useEdit() {\n  const todo = startQuery().todos({ limit: 1 })[0]!;\n` +
          "  const { register } = useAcmeForm({ defaultValues: todo });\n  return register('text');\n}\n";
        const modules = { 'named.ts': '@acme/forms', 'relative.ts': '../../../packages/forms', 'aliased.ts': '~forms' };
        for (const [name, from] of Object.entries(modules))
          writeFileSync(join(web, 'src', name), `import { useAcmeForm } from '${from}';\n${body}`);
        const compiler = await Compiler.create(
          resolveConfig({ root: web, schema: 'schema.graphql', backend, keyFields: false }),
        );
        try {
          const outcome = (name: string) => {
            const result = compiler.transform(join(web, 'src', name))!;
            return [
              ...result.diagnostics.map((diagnostic) => diagnostic.code),
              ...result.operations.map((operation) => (/\btext\b/.test(operation.document) ? 'text' : 'no text')),
            ];
          };
          expect(Object.keys(modules).map(outcome)).toEqual([['text'], ['text'], ['text']]);
        } finally {
          compiler.close();
        }
      } finally {
        rmSync(at, { recursive: true, force: true });
      }
    },
    compileLimit(3),
  );

  it(
    'follows a react-hook-form form once the package is installed, and one a package that depends on it hands on',
    async () => {
      // The form rule is off in a program without react-hook-form (`formPackages`); an install brings its files in, and the
      // session compiles every module again with it on.
      const installed = join(import.meta.dirname, '..', 'node_modules');
      const at = mkdtempSync(join(tmpdir(), 'tactiql-forms-'));
      mkdirSync(join(at, 'src'));
      mkdirSync(join(at, 'node_modules', '@types'), { recursive: true });
      symlinkSync(join(installed, '@types', 'react'), join(at, 'node_modules', '@types', 'react'));
      copyFileSync(runtimeStub, join(at, 'src', 'runtime.d.ts'));
      for (const name of ['schema.graphql', 'tsconfig.json'])
        copyFileSync(join(import.meta.dirname, 'fixtures', 'app', name), join(at, name));
      // A kit that hands on react-hook-form's hook under its own name, and says it depends on it.
      mkdirSync(join(at, 'node_modules', 'form-kit'));
      writeFileSync(
        join(at, 'node_modules', 'form-kit', 'package.json'),
        JSON.stringify({ name: 'form-kit', types: 'index.d.ts', peerDependencies: { 'react-hook-form': '*' } }),
      );
      writeFileSync(
        join(at, 'node_modules', 'form-kit', 'index.d.ts'),
        "export { useForm as useKitForm } from 'react-hook-form';\n",
      );
      const body = (hook: string) =>
        `import { startQuery } from './graphql';\nexport function useEdit() {\n  const todo = startQuery().todos({ limit: 1 })[0]!;\n` +
        `  const { register } = ${hook}({ defaultValues: todo });\n  return register('text');\n}\n`;
      writeFileSync(join(at, 'src', 'edit.ts'), `import { useForm } from 'react-hook-form';\n${body('useForm')}`);
      writeFileSync(join(at, 'src', 'kit.ts'), `import { useKitForm } from 'form-kit';\n${body('useKitForm')}`);
      const session = new BuildSession({ config: { root: at, schema: 'schema.graphql', backend, keyFields: false } });
      try {
        await session.start(at, { serve: false, production: false });
        const outcome = (name: string) => {
          const result = session.transform(join(at, 'src', name), readFileSync(join(at, 'src', name), 'utf8'))!;
          return [
            ...result.errors.map((error) => error.code),
            ...result.operations.map((operation) => (/\btext\b/.test(operation.document) ? 'text' : 'no text')),
          ];
        };
        // Not installed: its hook is typed any where it is imported.
        expect([outcome('edit.ts'), outcome('kit.ts')]).toEqual([
          ['TACTIQL1160', 'no text'],
          ['TACTIQL1160', 'no text'],
        ]);
        symlinkSync(join(installed, 'react-hook-form'), join(at, 'node_modules', 'react-hook-form'));
        expect(
          session
            .changed([{ file: join(at, 'node_modules', 'react-hook-form'), event: 'create' }])
            .map((file) => file.slice(at.length)),
        ).toEqual(['/src/edit.ts', '/src/kit.ts']);
        expect([outcome('edit.ts'), outcome('kit.ts')]).toEqual([['text'], ['text']]);
      } finally {
        session.close();
        rmSync(at, { recursive: true, force: true });
      }
    },
    compileLimit(4),
  );
});
