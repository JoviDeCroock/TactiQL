import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Kind, parse, validate, visit } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  Compiler,
  codes,
  formatDiagnostic,
  registry,
  resolveConfig,
  undocumentedCodes,
  type BackendName,
} from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');
const file = (name: string) => join(root, 'src', name);
/** The optimistic values' own fixtures, in a project of their own (see lists.test.ts). */
const small = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'optimistic');

/** One compiler of the fixture app per backend, for every describe below that transforms its modules. */
const appCompilers = new Map<BackendName, Promise<Compiler>>();
const appCompiler = (backend: BackendName) => {
  if (!appCompilers.has(backend))
    appCompilers.set(backend, Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend })));
  return appCompilers.get(backend)!;
};
afterAll(async () => {
  for (const compiler of appCompilers.values()) (await compiler).close();
});

describe('diagnostics registry', () => {
  it('documents every code', () => {
    // A code without an entry still works (its message is all there is), but the agent
    // guide and `tactiql explain` would have nothing to say: this lists the ones missing.
    expect(undocumentedCodes()).toEqual([]);
    for (const [code, info] of Object.entries(registry)) {
      expect(Object.values(codes), code).toContain(code);
      expect(info.recipes.length, code).toBeGreaterThan(0);
    }
  });

  it('has no code in two of the files that hold its entries', async () => {
    // `entries` spreads the registry-*.ts files into one object: a code in two of them would
    // not be a type error, and the later file's entry would replace the other without a word.
    const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'diagnostics');
    const files = readdirSync(src)
      .filter((name) => /^registry-\d+\.ts$/.test(name))
      .sort();
    const holder = new Map<string, string>();
    const twice: string[] = [];
    for (const name of files) {
      const module = (await import(join(src, name))) as Record<string, Record<string, unknown>>;
      for (const entries of Object.values(module)) {
        for (const code of Object.keys(entries)) {
          const first = holder.get(code);
          if (first) twice.push(`${code} is in ${first} and ${name}`);
          else holder.set(code, name);
        }
      }
    }
    expect(twice).toEqual([]);
    // Every code of the registry is in one of them: the files read above are all there are.
    expect([...holder.keys()].sort()).toEqual(Object.keys(registry).sort());
  });
});

describe('diagnostics', () => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await appCompiler('typescript');
  });

  it('carry a title and the recipe, and a fix where it is certain', () => {
    const [note, avatar] = compiler.transform(file('uncalled.ts'))!.diagnostics;
    expect(note).toMatchObject({ code: 'TACTIQL1002', title: 'Field with arguments read without calling it' });
    expect(note!.message).toContain('Its arguments are optional, but it can be null');
    // The recipe for this cause: call it with none.
    expect(note!.recipe).toBe('call-with-none');
    expect(note!.help).toContain('+ todo.note()');
    const source = readFileSync(file('uncalled.ts'), 'utf8');
    const [edit] = note!.fix!.edits;
    expect(source.slice(0, edit!.start) + edit!.text + source.slice(edit!.end)).toContain('return todo.note().length;');
    // `avatar(size: Int!)` needs a value the compiler cannot pick.
    expect(avatar).toMatchObject({ code: 'TACTIQL1002', recipe: 'pass-arguments' });
    expect(avatar!.message).toContain('avatar({ size: <Int!> })');
    expect(avatar!.help).toContain('user.avatar({ size: 64 })');
    expect(avatar!.fix).toBeUndefined();
  });

  it('point at the other place involved', () => {
    const diagnostics = compiler.transform(file('argErrors.tsx'))!.diagnostics;
    const conflict = diagnostics.find((diagnostic) => diagnostic.code === 'TACTIQL2005')!;
    expect(conflict.related).toEqual([
      expect.objectContaining({ line: 18, column: 34, message: 'first site of ArgItem, with comments: 1' }),
    ]);
    // The help is about this code, not the registry's generic example: the field the child
    // reads with the argument, read in the parent at each place, keeps both values.
    expect(conflict.message).toContain('and ArgItem reads comments({ first: comments }) with them');
    expect(conflict.recipe).toBe('read-in-parent');
    expect(conflict.help).toMatchInlineSnapshot(`
      "Read comments where both are rendered, once for each, and pass the value as a prop instead of the object (the child can still take the object for its other fields):
        argErrors.tsx:18:34  todo.comments({ first: 1 })
        argErrors.tsx:18:67  todo.comments({ first: 2 })
      Or pass ArgItem the same "comments" in both places:
        argErrors.tsx:18:34  comments: 1
        argErrors.tsx:18:67  comments: 2
      Or render one of them from a component that starts its own query.
      Render the component by name in JSX, where the compiler can pass it keys of its own:
        - export function Profile() {
        -   const viewer = startQuery().viewer;
        -   return viewer && <><Chip user={viewer} size={24} />{Chip({ user: viewer, size: 96 })}</>;
        - }
        + export function Profile() {
        +   const viewer = startQuery().viewer;
        +   return viewer && <><Chip user={viewer} size={24} /><Chip user={viewer} size={96} /></>;
        + }"
    `);
    const missing = diagnostics.find((diagnostic) => diagnostic.code === 'TACTIQL1011')!;
    expect(missing.related![0]).toMatchObject({ file: file('ArgProps.tsx'), message: 'ArgProps_todo is defined here' });
  });

  it('format with a code frame under the exact range, then help', () => {
    const [diagnostic] = compiler.transform(file('errors.ts'))!.diagnostics;
    const text = formatDiagnostic(diagnostic!, { cwd: root, color: false });
    expect(text.split('\n').slice(0, 4).join('\n')).toMatchInlineSnapshot(`
      "src/errors.ts:7:10 - error TACTIQL1001: Cannot tell where "todo" comes from: the code of "loadTodo" is out of sight (a function-typed value, say), so it may return data from anywhere. Read the data from startQuery() where it is used or receive it as a parameter, or write the function where the compiler sees its code (inline, or declared with its body in the project). Schema data has to be read from startQuery() or from a parameter of the function it is used in, so the compiler knows which query to add the fields to.
        |
      7 |   return todo.text;
        |          ^^^^"
    `);
    expect(text).toContain('help: Receive the data as a parameter');
    expect(text).not.toContain('\x1b[');
    expect(formatDiagnostic(diagnostic!, { cwd: root, color: true })).toContain('\x1b[31m^^^^\x1b[0m');
    // A directory beside the root whose name starts with the root's is not in it.
    const beside = { ...diagnostic!, file: `${root}-ui/src/Row.tsx` };
    expect(formatDiagnostic(beside, { cwd: root, color: false })).toMatch(`${root}-ui/src/Row.tsx:7:10 - `);
  });
});

describe('one mistake, one diagnostic', () => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await appCompiler('typescript');
  });

  it("says a call of the program's in an argument is not moved to the query start, without an invalid document after it", () => {
    const diagnostics = compiler.transform(file('cascade/numberArgument.tsx'))!.diagnostics;
    expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['TACTIQL1004']);
    const [diagnostic] = diagnostics;
    expect(diagnostic!.message).toBe(
      '"idOfSlug(id)" must be known when startQuery() runs, but it calls idOfSlug(). Of calls, only the language\'s conversions of strings, ' +
        'numbers and booleans are computed where the query starts (Number(x), parseInt(x), Math.max(a, b), text.trim(), n.toFixed(2)). ' +
        'Compute the value before startQuery() (const idValue = idOfSlug(id);) and pass idValue instead.',
    );
    expect(diagnostic!.message).not.toContain('`let`');
    expect(diagnostic!.help).toContain('+ const idValue = idOfSlug(id);\n  + const query = startQuery();');
    expect(
      compiler.check([file('cascade/numberArgument.tsx')]).diagnostics.map((diagnostic) => diagnostic.code),
    ).toEqual(['TACTIQL1004']);
  });

  it('reports data lost once, however often it is read, with the other reads as related', () => {
    // A value from useState read four times, through a nested object and a callback of map().
    const diagnostics = compiler.transform(file('cascade/context.tsx'))!.diagnostics;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '15:12 TACTIQL1001',
    ]);
    const [diagnostic] = diagnostics;
    expect(diagnostic!.message).toContain('"todo" keeps a Todo across renders (useState)');
    expect(diagnostic!.message).toContain(
      'It is read or set in 5 other places (listed as related), which this fixes too.',
    );
    expect(diagnostic!.related!.map((related) => `${related.line}:${related.column} ${related.message}`)).toEqual([
      '16:39 also read here, from the same data: "todo"',
      '17:14 also read here, from the same data: "todo"',
      '17:14 also read here, from the same data: "todo.author"',
      '18:8 also read here, from the same data: "todo"',
      '18:57 also read here, from the same data: "comment"',
    ]);
  });

  it('does not report reads of a field whose arguments were rejected', () => {
    const diagnostics = compiler.transform(file('cascade/objectArgument.tsx'))!.diagnostics;
    // `query.todos(args)` read through map() and through destructuring, and `user?.avatar.length`.
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '5:29 TACTIQL1003',
      '11:31 TACTIQL1003',
      '18:10 TACTIQL1002',
    ]);
  });
});

/**
 * Programs with one mistake each (src/cascade/mistakes/, on the line marked `// mistake`):
 * one diagnostic, at the mistake or with it as the related location (a read that cannot be
 * traced is reported at the read, with the call its data comes from).
 */
describe.each(['typescript', 'tsrs'] as const)('one mistake, one diagnostic, at the mistake, on %s', (backend) => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await appCompiler(backend);
  });

  const mistakes: [string, string][] = [
    ['OpaqueCall', 'TACTIQL1001'],
    ['UnknownCallbackSource', 'TACTIQL1001'],
    ['NullableMethodPlain', 'TACTIQL1002'],
    ['RequiredMethodPlain', 'TACTIQL1002'],
    ['SpreadArguments', 'TACTIQL1003'],
    ['NonliteralArguments', 'TACTIQL1003'],
    ['CallArgument', 'TACTIQL1004'],
    ['ChangedArgument', 'TACTIQL1004'],
    ['ReadInExecutor', 'TACTIQL1010'],
    ['SpreadExecutor', 'TACTIQL1032'],
    ['DynamicKey', 'TACTIQL1013'],
    ['RefetchPart', 'TACTIQL1066'],
    ['ErrorsWithoutPartial', 'TACTIQL1100'],
    ['PageNoRead', 'TACTIQL1064'],
    ['AsyncPage', 'TACTIQL1063'],
    ['PassingPage', 'TACTIQL1062'],
    ['SubscriptionReducer', 'TACTIQL1031'],
    ['DetachedFetch', 'TACTIQL1120'],
    ['NonlocalDefinition', 'TACTIQL1092'],
    ['InlineDefinition', 'TACTIQL1090'],
  ];

  it.each(mistakes)('%s: %s', (name, code) => {
    const path = file(`cascade/mistakes/${name}.ts`);
    const line =
      readFileSync(path, 'utf8')
        .split('\n')
        .findIndex((text) => text.includes('// mistake')) + 1;
    const diagnostics = compiler.transform(path)!.diagnostics;
    expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([code]);
    const [diagnostic] = diagnostics;
    expect([diagnostic!.line, ...(diagnostic!.related ?? []).map((related) => related.line)]).toContain(line);
  });

  it('names the call that lost the data, also when its result is kept in a binding first', () => {
    const [bound] = compiler.transform(file('cascade/mistakes/UnknownCallbackSource.ts'))!.diagnostics;
    expect(bound!.message).toContain('Cannot tell where "t" comes from: the code of "getRows" is out of sight');
    expect(bound!.related![0]).toMatchObject({ line: 5, message: 'the data comes from here: "getRows()"' });
    const [direct] = compiler.transform(file('cascade/mistakes/OpaqueCall.ts'))!.diagnostics;
    expect(direct!.message).toContain('the code of "load" is out of sight');
    expect(direct!.related![0]).toMatchObject({ line: 5, message: 'the data comes from here: "load()"' });
  });
});

/**
 * The options of a mutation call, one mistake per program (src/executors/review/, on line 13):
 * the code, and the text it is reported at. A computed name the checker types as one of
 * `optimistic`, `remove` or `insert` is read as that name, like any other computed name.
 */
describe.each(['typescript', 'tsrs'] as const)('mutation options, one mistake, one diagnostic, on %s', (backend) => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await appCompiler(backend);
  });

  const options: [string, string, string][] = [
    ['01', 'TACTIQL1070', 'object }'], // optimistic in a variable
    ['02', 'TACTIQL1070', '...object'], // a spread in the optimistic value
    ['03', 'TACTIQL1071', '{ done: true }'], // no key fields
    ['04', 'TACTIQL1070', 'object }'], // an object in a variable under a payload without keys
    ['05', 'TACTIQL1072', '{ id, done: true }'], // an interface without __typename
    ['06', 'TACTIQL1072', 'String(typename),'], // __typename typed string (a union of literals, `subject.__typename`, is taken)
    ['07', 'TACTIQL1073', 'comments: []'], // a field with arguments that returns objects with key fields
    ['08', 'TACTIQL1075', "bogus: 'x'"], // a field the type does not have
    ['09', 'TACTIQL1074', '{ id, done: true }'], // a list result
    ['10', 'TACTIQL1125', '{ id }'], // a scalar result without the type
    ['11', 'TACTIQL1126', 'keyless'], // remove of a type without keys
    ['13', 'TACTIQL1070', 'props.removal'], // remove in an options variable
    ['14', 'TACTIQL1070', '...props.removal'], // remove in a spread
    ['16', 'TACTIQL1127', 'todos.slice()'], // a list made in the code
    ['17', 'TACTIQL1128', 'Math.random()'], // a call in the arguments of into
    ['18', 'TACTIQL1129', 'bogus: 1'], // a nested field the type does not have
    ['19', 'TACTIQL1070', 'props.unknown'], // options of type any
    ['20', 'TACTIQL1129', '{ id }'], // a union item without __typename
  ];

  it.each(options)('Diagnostic%s: %s', (name, code, text) => {
    const path = file(`executors/review/Diagnostic${name}.tsx`);
    const diagnostics = compiler.transform(path)!.diagnostics;
    expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([code]);
    const [diagnostic] = diagnostics;
    expect(diagnostic!.line).toBe(13);
    expect(
      readFileSync(path, 'utf8')
        .split('\n')[12]!
        .slice(diagnostic!.column - 1),
    ).toMatch(new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    expect(compiler.check([path]).diagnostics.map((diagnostic) => diagnostic.code)).toEqual([code]);
  });

  it(
    'reports a mutation call whose arguments and options are not where they go, one diagnostic each, with help for its cause',
    async () => {
      const values = await Compiler.create(resolveConfig({ root: small, schema: 'schema.graphql', backend }));
      expect(values.check([join(small, 'src', 'calls/Calls.tsx')]).diagnostics).toEqual([]);
      const { diagnostics } = values.check([join(small, 'src', 'calls/CallErrors.tsx')]);
      values.close();
      expect(
        diagnostics.map(
          (diagnostic) =>
            `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.title}: ${diagnostic.help!.split('\n')[0]}`,
        ),
      ).toEqual([
        '7:35 TACTIQL1032 A mutation or subscription call does not have its arguments and options where they go: Pass only the options to a mutation without arguments:',
        '8:35 TACTIQL1032 A mutation or subscription call does not have its arguments and options where they go: Pass only the options to a mutation without arguments:',
        '9:63 TACTIQL1032 A mutation or subscription call does not have its arguments and options where they go: Pass the arguments object, then one options object:',
        '10:31 TACTIQL1032 A mutation or subscription call does not have its arguments and options where they go: Pass the options second, after the arguments:',
        '11:43 TACTIQL1032 A mutation or subscription call does not have its arguments and options where they go: Use the options the runtime has:',
        '12:48 TACTIQL1032 A mutation or subscription call does not have its arguments and options where they go: Use the options the runtime has:',
        '13:48 TACTIQL1032 A mutation or subscription call does not have its arguments and options where they go: Use the options the runtime has:',
      ]);
      expect(diagnostics[0]!.message).toContain('clearCompleted({ optimistic: ... })');
      expect(diagnostics[5]!.message).toContain('optimistc for optimistic?');
      expect(diagnostics[6]!.message).toContain('optimsitc for optimistic?');
    },
    compileLimit(1),
  ); // it starts a compiler of its own

  it('names every option that options of type any may hide', () => {
    const [diagnostic] = compiler.transform(file('executors/review/Diagnostic19.tsx'))!.diagnostics;
    for (const option of ['optimistic', 'remove', 'insert']) expect(diagnostic!.message).toContain(`{ ${option}: `);
  });

  it('reads a computed name typed as one option name as that option', () => {
    const removed = compiler.check([file('executors/review/Diagnostic12.tsx')]);
    expect(removed.diagnostics).toEqual([]);
    expect(
      removed.operations.find((operation) => operation.name === 'Diagnostic12_deleteTodoMutation')!.entities,
    ).toEqual({ Todo: { keys: ['id'], fields: [] } });
    const inserted = compiler.transform(file('executors/review/Diagnostic15.tsx'))!;
    expect(inserted.diagnostics).toEqual([]);
    expect(inserted.code).toContain(
      `{ [props.insertName]: { into: { parent: null, key: "todos_40b2a072", type: "Todo", args: {"limit":10} }, value: { id, text: 'a', done: false, author: null, comments: [] } } }`,
    );
  });
});

describe('help written for the site', () => {
  it(
    'names the import of the type to write, wraps the stored field with its own arguments, and gives one example in help and recipe',
    { timeout: compileLimit(5) },
    async () => {
      const project = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-site-help-')));
      try {
        writeFileSync(join(project, 'schema.graphql'), readFileSync(join(root, 'schema.graphql')));
        writeFileSync(join(project, 'tsconfig.json'), readFileSync(join(root, 'tsconfig.json')));
        mkdirSync(join(project, 'src', 'screens'), { recursive: true });
        copyFileSync(runtimeStub, join(project, 'src', 'runtime.d.ts'));
        writeFileSync(
          join(project, 'src', 'screens', 'list.ts'),
          [
            "import { startMutation, startQuery } from '../graphql';",
            '',
            'const pageSize = (count: string) => Number(count) * 10;',
            '',
            'function textOf(todo: any) {',
            '  return todo.text;',
            '}',
            '',
            'export function useList(count: string) {',
            '  const mutation = startMutation();',
            '  const add = mutation.addTodo;',
            '  return [add, startQuery().todos({ limit: pageSize(count) }).map((todo) => textOf(todo))];',
            '}',
            '',
          ].join('\n'),
        );
        const compiler = await Compiler.create(
          resolveConfig({ root: project, schema: 'schema.graphql', backend: 'typescript' }),
        );
        try {
          const diagnostics = compiler.check().diagnostics;
          const of = (code: string) => diagnostics.find((diagnostic) => diagnostic.code === code)!;
          expect(diagnostics.map((diagnostic) => diagnostic.code).sort()).toEqual([
            'TACTIQL1004',
            'TACTIQL1010',
            'TACTIQL1160',
          ]);
          // TACTIQL1160: the type to write, and where it is imported from, from this module.
          expect(of('TACTIQL1160').message).toContain(
            'Type "todo" as Todo (import type { Todo } from \'../graphql\').',
          );
          // TACTIQL1010: the stored field as a function with its required arguments (done has a default).
          expect(of('TACTIQL1010').example).toEqual({
            before: 'const add = mutation.addTodo;',
            after: 'const add = (text: string) => mutation.addTodo({ text });',
          });
          expect(of('TACTIQL1010').help).toBe(
            'Call the field where it is used; wrap the call in a function to pass it around:\n' +
              '  - const add = mutation.addTodo;\n  + const add = (text: string) => mutation.addTodo({ text });',
          );
          // TACTIQL1004: the value named after the argument, passed by shorthand; the same example in help and recipe.
          expect(of('TACTIQL1004').example).toEqual({
            before: 'const query = startQuery();\n... { limit: pageSize(count) } ...',
            after: 'const limit = pageSize(count);\nconst query = startQuery();\n... { limit } ...',
            note: 'When it needs data of this query, read that in a child component with a query of its own, and pass it as a prop.',
          });
          expect(of('TACTIQL1004').help).toBe(
            'Compute the value before the query starts, and pass the result:\n' +
              '  - const query = startQuery();\n  - ... { limit: pageSize(count) } ...\n' +
              '  + const limit = pageSize(count);\n  + const query = startQuery();\n  + ... { limit } ...\n' +
              'When it needs data of this query, read that in a child component with a query of its own, and pass it as a prop.',
          );
        } finally {
          compiler.close();
        }
      } finally {
        rmSync(project, { recursive: true, force: true });
      }
    },
  );
});

describe('an invalid document', () => {
  /** The fixture's schema with `attachments` of two types that return `size` differently, compiled with `source`. */
  async function compiled(source: string, use: (compiler: Compiler, project: string) => void) {
    const project = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-invalid-')));
    try {
      const schema = readFileSync(join(root, 'schema.graphql'), 'utf8')
        .replace('  viewer: User\n', '  viewer: User\n  attachments: [Attachment!]!\n')
        .concat('\ntype Photo { size: Int! }\ntype Note { size: String }\nunion Attachment = Photo | Note\n');
      writeFileSync(join(project, 'schema.graphql'), schema);
      writeFileSync(join(project, 'tsconfig.json'), readFileSync(join(root, 'tsconfig.json')));
      mkdirSync(join(project, 'src'));
      copyFileSync(runtimeStub, join(project, 'src', 'runtime.d.ts'));
      writeFileSync(join(project, 'src', 'sizes.ts'), source);
      const compiler = await Compiler.create(
        resolveConfig({ root: project, schema: 'schema.graphql', backend: 'typescript' }),
      );
      try {
        use(compiler, project);
      } finally {
        compiler.close();
      }
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  }

  it('is none for a field two types of a union return differently: each is asked for it under a key of its own', async () => {
    const source =
      "import { startQuery } from './graphql';\n\nexport function Sizes() {\n  return startQuery().attachments.map((attachment) => attachment.size);\n}\n";
    await compiled(source, (compiler, project) => {
      const { diagnostics, operations } = compiler.check();
      expect(diagnostics).toEqual([]);
      const [operation] = operations;
      expect(validate(compiler.schema.schema, parse(operation!.sent))).toEqual([]);
      const [[key, name]] = Object.entries(operation!.names!) as [[string, string]];
      expect(name).toBe('size');
      expect(operation!.sent).toContain(`${key}: size`);
      expect(compiler.transform(join(project, 'src', 'sizes.ts'))!.code).toContain(`"names":{"${key}":"size"}`);
    });
  });

  it('is reported at the argument it comes from, not as a compiler bug, when the schema gave it another type', async () => {
    const source =
      "import { startQuery } from './graphql';\n\nexport function useFace() {\n  return startQuery().viewer?.avatar({ size: 48 });\n}\n";
    await compiled(source, (compiler, project) => {
      expect(compiler.check().diagnostics).toEqual([]);
      const schema = join(project, 'schema.graphql');
      writeFileSync(schema, readFileSync(schema, 'utf8').replace('avatar(size: Int!)', 'avatar(size: String!)'));
      compiler.reloadSchema();
      const found = compiler.check().diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL2003');
      expect(found.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.recipe}`)).toEqual([
        '4:10 match-the-schema',
      ]);
      expect(found[0]!.help).toContain('tactiql codegen');
      expect(found[0]!.help).not.toContain('report');
    });
  });
});

/**
 * Every mutation of the fixture app, with payloads of interfaces and unions, compiles in both
 * `mutationResults` modes: an abstract payload is selected per type it can be, and a field two
 * of those types return differently (`Todo.author: User`, `Comment.author: User!`) is left out.
 */
/** The fields each inline fragment of `field` selects, by type condition. */
const inlineFields = (document: string, field: string) => {
  const found: Record<string, string[]> = {};
  visit(parse(document), {
    Field(node) {
      if (node.name.value !== field) return;
      for (const selection of node.selectionSet?.selections ?? []) {
        if (selection.kind !== Kind.INLINE_FRAGMENT) continue;
        found[selection.typeCondition!.name.value] = selection.selectionSet.selections.flatMap((each) =>
          each.kind === Kind.FIELD ? [each.name.value] : [],
        );
      }
    },
  });
  return found;
};

// Which fields a payload selects is decided where operations are linked, from the schema: on one backend (the analysis
// of the app's modules is run on both by the tests above and by compiler.test.ts).
describe('abstract payloads', () => {
  const backend = 'typescript';
  let project: string;
  beforeAll(() => {
    project = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-abstract-')));
    cpSync(root, project, { recursive: true });
    const schema =
      readFileSync(join(project, 'schema.graphql'), 'utf8') +
      '\nextend type Mutation { saveAbstract(id: ID!): AbstractPayload! }\n' +
      'type AbstractPayload { node: Node, result: SearchResult, nodes: [Node!]! }\n';
    writeFileSync(join(project, 'schema.graphql'), schema);
    writeFileSync(
      join(project, 'src', 'executors', 'abstractPayload.tsx'),
      `import { startMutation, startQuery } from '../graphql';

// Nothing read from the payload: the keyed objects of its interface and union fields are selected.
export function Payload({ id }: { id: string }) {
  const mutation = startMutation();
  return [startQuery().todo({ id })?.text, () => mutation.saveAbstract({ id })];
}

// Todo.author is User, Comment.author is User!: one response key cannot have both.
export function Shared({ id }: { id: string }) {
  const mutation = startMutation();
  const todo = startQuery().todo({ id });
  return [todo?.author?.id, todo?.comments({ first: 1 }).map((comment) => comment.author.id), async () => {
    const result = await mutation.pin({ id });
    if (result?.__typename === 'Todo') return result.done;
    if (result?.__typename === 'Comment') return result.body;
  }];
}
`,
    );
  });
  afterAll(() => rmSync(project, { recursive: true, force: true }));

  // With Graphcache, the result carries for other queries what any query reads of a type; with
  // urql's document cache, only what spares a query a request.
  it.each([
    ['shared', false],
    ['own', false],
    ['shared', true],
  ] as const)('compile with mutationResults: %s (Graphcache: %s)', async (mutationResults, graphcache) => {
    const compiler = await Compiler.create(
      resolveConfig({ root: project, schema: 'schema.graphql', backend, mutationResults, graphcache }),
    );
    try {
      const { diagnostics, operations } = compiler.check();
      expect(diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL2003')).toEqual([]);
      expect(operations.filter((operation) => operation.kind === 'mutation').length).toBeGreaterThan(20);
      const payload = operations.find(
        (operation) => operation.name === 'abstractPayload_Payload_saveAbstractMutation',
      )!.document;
      // The union's members have no key fields in common: each is selected with its own.
      expect(inlineFields(payload, 'result')).toMatchObject({
        Todo: expect.arrayContaining(['id']),
        User: expect.arrayContaining(['id']),
      });
      const pin = operations.find((operation) => operation.name === 'abstractPayload_Shared_pinMutation')!.document;
      // Carried for other queries on both members, author would be one response key of two types: it is left out. With
      // the document cache only the Todo carries it (a query holds the todo by its id and reads its author; none a comment).
      expect(inlineFields(pin, 'pin').Comment).not.toContain('author');
      if (mutationResults === 'own' || graphcache) expect(pin).not.toContain('author');
      else expect(inlineFields(pin, 'pin').Todo).toContain('author');
      // An interface the code does not narrow carries nothing for other queries: the types it can be get no fields of their own.
      for (const field of ['node', 'nodes']) expect(inlineFields(payload, field).Todo).toBeUndefined();
    } finally {
      compiler.close();
    }
  });
});

describe('docs/guide/errors.md', () => {
  it('lists every documented code in its table of errors', () => {
    const errors = readFileSync(join(root, '..', '..', '..', '..', '..', 'docs', 'guide', 'errors.md'), 'utf8');
    for (const code of Object.keys(registry)) expect(errors, code).toContain(`| ${code} |`);
  });
});
