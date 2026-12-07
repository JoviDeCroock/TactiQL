import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Compiler, codes, formatDiagnostic, registry, resolveConfig, undocumentedCodes } from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');
const file = (name: string) => join(root, 'src', name);

describe('diagnostics registry', () => {
  it('documents every code', () => {
    // A code without an entry still works (its message is all there is), but the agent
    // guide and `nogql explain` would have nothing to say: this lists the ones missing.
    expect(undocumentedCodes()).toEqual([]);
    for (const [code, info] of Object.entries(registry)) {
      expect(Object.values(codes), code).toContain(code);
      expect(info.recipes.length, code).toBeGreaterThan(0);
    }
  });
});

describe('diagnostics', () => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript' }));
  });
  afterAll(() => compiler.close());

  it('carry a title and the recipe, and a fix where it is certain', () => {
    const [note, avatar] = compiler.transform(file('uncalled.ts'))!.diagnostics;
    expect(note).toMatchObject({ code: 'NOGQL1002', title: 'Field with arguments read without calling it' });
    expect(note!.message).toContain('Its arguments are optional, but it can be null');
    expect(note!.help).toContain('user.avatar({ size: 64 })');
    const source = readFileSync(file('uncalled.ts'), 'utf8');
    const [edit] = note!.fix!.edits;
    expect(source.slice(0, edit!.start) + edit!.text + source.slice(edit!.end)).toContain('return todo.note().length;');
    // `avatar(size: Int!)` needs a value the compiler cannot pick.
    expect(avatar).toMatchObject({ code: 'NOGQL1002' });
    expect(avatar!.fix).toBeUndefined();
  });

  it('point at the other place involved', () => {
    const diagnostics = compiler.transform(file('argErrors.tsx'))!.diagnostics;
    const conflict = diagnostics.find((diagnostic) => diagnostic.code === 'NOGQL2005')!;
    expect(conflict.related).toEqual([
      expect.objectContaining({ line: 18, column: 34, message: 'first spread of ArgItem_todo, with comments: 1' }),
    ]);
    // The help is about this code, not the registry's generic example.
    expect(conflict.help).toMatchInlineSnapshot(`
      "Pass ArgItem_todo the same "comments" in both places:
        argErrors.tsx:18:34  comments: 1
        argErrors.tsx:18:72  comments: 2
      Or render one of them from a component that starts its own query."
    `);
    const missing = diagnostics.find((diagnostic) => diagnostic.code === 'NOGQL1011')!;
    expect(missing.related![0]).toMatchObject({ file: file('ArgProps.tsx'), message: 'ArgProps_todo is defined here' });
  });

  it('format with a code frame under the exact range, then help', () => {
    const [diagnostic] = compiler.transform(file('errors.ts'))!.diagnostics;
    const text = formatDiagnostic(diagnostic!, { cwd: root, color: false });
    expect(text.split('\n').slice(0, 4).join('\n')).toMatchInlineSnapshot(`
      "src/errors.ts:7:10 - error NOGQL1001: Cannot tell where "todo" comes from: the code of "loadTodo" is out of sight (a function-typed value, say), so it may return data from anywhere. Schema data has to be read from startQuery() or from a parameter of the function it is used in, so the compiler knows which query to add the fields to.
        |
      7 |   return todo.text;
        |          ^^^^"
    `);
    expect(text).toContain('help: Receive the data as a parameter');
    expect(text).not.toContain('\x1b[');
    expect(formatDiagnostic(diagnostic!, { cwd: root, color: true })).toContain('\x1b[31m^^^^\x1b[0m');
  });
});

describe('one mistake, one diagnostic', () => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript' }));
  });
  afterAll(() => compiler.close());

  it('says a call in an argument is not moved to the query start, without an invalid document after it', () => {
    const diagnostics = compiler.transform(file('cascade/numberArgument.tsx'))!.diagnostics;
    expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['NOGQL1004']);
    const [diagnostic] = diagnostics;
    expect(diagnostic!.message).toBe(
      '"String(Number(id))" must be known when startQuery() runs, but it calls String(), and calls are not moved to where the query ' +
        'starts. Compute the value before startQuery() (const idValue = String(Number(id));) and pass idValue instead.',
    );
    expect(diagnostic!.message).not.toContain('`let`');
    expect(diagnostic!.help).toContain('+ const idValue = String(Number(id));\n  + const query = startQuery();');
    expect(compiler.check([file('cascade/numberArgument.tsx')]).diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['NOGQL1004']);
  });

  it('reports data lost once, however often it is read, with the other reads as related', () => {
    // A value from useContext read four times, through a nested object and a callback of map().
    const diagnostics = compiler.transform(file('cascade/context.tsx'))!.diagnostics;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual(['15:12 NOGQL1001']);
    const [diagnostic] = diagnostics;
    expect(diagnostic!.message).toContain('"useContext" keeps its value across renders');
    expect(diagnostic!.message).toContain('The same data is read in 5 other places (listed as related), which this fixes too.');
    expect(diagnostic!.related!.map((related) => `${related.line}:${related.column} ${related.message}`)).toEqual([
      '11:16 the data comes from here: "useContext(TodoContext)"',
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
      '5:29 NOGQL1003',
      '11:31 NOGQL1003',
      '18:10 NOGQL1002',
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
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
  });
  afterAll(() => compiler.close());

  const mistakes: [string, string][] = [
    ['OpaqueCall', 'NOGQL1001'], ['UnknownCallbackSource', 'NOGQL1001'], ['NullableMethodPlain', 'NOGQL1002'], ['RequiredMethodPlain', 'NOGQL1002'],
    ['SpreadArguments', 'NOGQL1003'], ['NonliteralArguments', 'NOGQL1003'], ['CallArgument', 'NOGQL1004'], ['ChangedArgument', 'NOGQL1004'],
    ['ReadInExecutor', 'NOGQL1010'], ['SpreadExecutor', 'NOGQL1032'], ['DynamicKey', 'NOGQL1013'], ['RefetchPart', 'NOGQL1066'],
    ['ErrorsWithoutPartial', 'NOGQL1100'], ['PageNoRead', 'NOGQL1064'], ['AsyncPage', 'NOGQL1063'], ['PassingPage', 'NOGQL1062'],
    ['SubscriptionReducer', 'NOGQL1031'], ['DetachedFetch', 'NOGQL1120'], ['NonlocalDefinition', 'NOGQL1092'], ['InlineDefinition', 'NOGQL1090'],
  ];

  it.each(mistakes)('%s: %s', (name, code) => {
    const path = file(`cascade/mistakes/${name}.ts`);
    const line = readFileSync(path, 'utf8').split('\n').findIndex((text) => text.includes('// mistake')) + 1;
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

describe('an invalid document', () => {
  it('is reported at the read it comes from, not as a compiler bug, when its fields can be traced', async () => {
    // A field two members of a union return with different types: GraphQL rejects
    // selecting it under one name, which the compiler does not alias around yet.
    const project = realpathSync(mkdtempSync(join(tmpdir(), 'nogql-invalid-')));
    try {
      const schema = readFileSync(join(root, 'schema.graphql'), 'utf8')
        .replace('  viewer: User\n', '  viewer: User\n  attachments: [Attachment!]!\n')
        .concat('\ntype Photo { size: Int! }\ntype Note { size: String }\nunion Attachment = Photo | Note\n');
      writeFileSync(join(project, 'schema.graphql'), schema);
      writeFileSync(join(project, 'tsconfig.json'), readFileSync(join(root, 'tsconfig.json')));
      mkdirSync(join(project, 'src'));
      const source = "import { startQuery } from './graphql';\n\nexport function Sizes() {\n  return startQuery().attachments.map((attachment) => attachment.size);\n}\n";
      writeFileSync(join(project, 'src', 'sizes.ts'), source);
      const compiler = await Compiler.create(resolveConfig({ root: project, schema: 'schema.graphql', backend: 'typescript' }));
      try {
        const [diagnostic, ...rest] = compiler.check().diagnostics;
        expect(rest).toEqual([]);
        expect(`${diagnostic!.line}:${diagnostic!.column} ${diagnostic!.code}`).toBe('4:55 NOGQL2003');
        expect(diagnostic!.message).toBe(
          'The query built for sizes_SizesQuery is not valid: Fields "size" conflict because they return conflicting types "String" and "Int!". ' +
            'It comes from "attachment.size" here, which the compiler builds this part of the query from.',
        );
        expect(diagnostic!.help).toContain('the compiler does not give each type its own alias yet');
        expect(diagnostic!.help).not.toContain('report');
      } finally {
        compiler.close();
      }
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });
});

describe('README', () => {
  it('lists every documented code in its table of errors', () => {
    const readme = readFileSync(join(root, '..', '..', '..', '..', '..', 'README.md'), 'utf8');
    for (const code of Object.keys(registry)) expect(readme, code).toContain(`| ${code} |`);
  });
});
