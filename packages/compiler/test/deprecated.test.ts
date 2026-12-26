/**
 * Reads of what the schema deprecates (fixtures/deprecated): the warning at each read written in the code (TACTIQL1372),
 * none for a field the compiler selects without a read (a key field), `diagnostics: { CODE: 'error' }` making it an
 * error wherever diagnostics are reported, the hover's line, the generated types' JSDoc, and the operations
 * snapshot's `deprecated` note with what `tactiql diff` says of it, and an editor's "find reads" (`readsAt`) from a field of
 * the generated module or a read, which lists what `tactiql why Type.field` lists.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  Compiler,
  diffJson,
  diffSnapshots,
  fieldReads,
  formatDiff,
  hoverAt,
  parseSnapshot,
  readsAt,
  renderSnapshot,
  resolveConfig,
  snapshotOf,
  type BackendName,
  type Diagnostic,
} from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'deprecated');
const file = join(root, 'src', 'reads.tsx');
const text = readFileSync(file, 'utf8');
const offsetOf = (needle: string, delta = 0) => {
  const index = text.indexOf(needle);
  if (index < 0) throw new Error(`no ${needle}`);
  return index + delta;
};
/** A diagnostic as `line:column severity message`, in source order. */
const said = (diagnostics: readonly Diagnostic[]) =>
  diagnostics
    .filter((diagnostic) => diagnostic.code === 'TACTIQL1372')
    .sort((a, b) => a.start - b.start)
    .map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.severity} ${diagnostic.message}`);

const WARNINGS = [
  '4:11 Todo.title is deprecated: Use `text`. Every read of it: tactiql why Todo.title.',
  '7:8 Todo.title is deprecated: Use `text`. Every read of it: tactiql why Todo.title.',
  // The schema's reason has no full stop: the message adds one.
  '7:29 Todo.label is deprecated: Use `text`. Every read of it: tactiql why Todo.label.',
  // @deprecated without a reason: GraphQL's own.
  '7:54 Todo.done is deprecated: No longer supported. Every read of it: tactiql why Todo.done.',
  '8:31 The argument "px" of Todo.avatar is deprecated: Use `size`.',
  // A read on the interface Item: deprecated on Todo, not on Note or Item.
  '20:17 Todo.label is deprecated: Use `text`. Every read of it: tactiql why Todo.label.',
];

describe.each<BackendName>(['typescript', 'tsrs'])('reads of what the schema deprecates, on %s', (backend) => {
  let compiler: Compiler;
  let raised: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', keys: { User: ['login'] }, backend }),
    );
    raised = await Compiler.create(
      resolveConfig({
        root,
        schema: 'schema.graphql',
        keys: { User: ['login'] },
        backend,
        diagnostics: { TACTIQL1372: 'error' },
      }),
    );
  }, compileLimit(2));
  afterAll(() => {
    compiler?.close();
    raised?.close();
  });

  it('warns at each read written in the code, with the schema reason, and not of a key field nothing reads or a read under tactiql-ignore', () => {
    const checked = compiler.check();
    expect(said(checked.diagnostics)).toEqual(WARNINGS.map((line) => line.replace(' ', ' warning ')));
    // The ones the code reads are fetched as before: a warning changes nothing of what is sent.
    const document = checked.operations
      .find((operation) => operation.name === 'reads_PageQuery')!
      .document.replace(/\s+/g, ' ');
    expect(document).toContain(
      'fragment reads_Row_todo on Todo { __typename avatar_5b4b5950: avatar(px: 24) avatar_70424ad1: avatar(size: 24) done id label text title }',
    );
    // User.login is every User's key: fetched, and nothing in the code reads it, so nothing says so.
    expect(document).toContain('fragment reads_Name_user on User { __typename login name }');
    // `todo.text` (the after of the recipe) is no warning; the read under `// tactiql-ignore TACTIQL1372` is none either.
    expect(
      checked.diagnostics.filter((diagnostic) => diagnostic.line === 16 || diagnostic.start === offsetOf('todo.text')),
    ).toEqual([]);
    expect(checked.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([]);
    // Each cause names its recipe: the field's read, or the argument sent.
    const recipes = checked.diagnostics
      .filter((diagnostic) => diagnostic.code === 'TACTIQL1372')
      .sort((a, b) => a.start - b.start)
      .map((diagnostic) => diagnostic.recipe);
    expect(recipes).toEqual([
      'read-replacement',
      'read-replacement',
      'read-replacement',
      'read-replacement',
      'send-replacement',
      'read-replacement',
    ]);
  });

  it("is an error with diagnostics: { TACTIQL1372: 'error' } in check and in transform, which then leaves the module as it is", () => {
    const checked = raised.check();
    expect(said(checked.diagnostics)).toEqual(WARNINGS.map((line) => line.replace(' ', ' error ')));
    const transformed = raised.transform(file)!;
    expect(said(transformed.diagnostics)).toEqual(WARNINGS.map((line) => line.replace(' ', ' error ')));
    expect(transformed.code).toBeUndefined();
    // Without it the module compiles, with the warnings.
    const plain = compiler.transform(file)!;
    expect(said(plain.diagnostics)).toEqual(WARNINGS.map((line) => line.replace(' ', ' warning ')));
    expect(plain.code).toBeDefined();
  });

  it('generates types an editor strikes through where the code reads a deprecated field or writes a deprecated argument', () => {
    // A member of the arguments' type takes its JSDoc from the lines before it only: a deprecated argument's type is one member a line.
    const generated = readFileSync(join(root, 'src', 'graphql.ts'), 'utf8');
    expect(generated).toContain(
      '  readonly avatar: $Field<string, {\n    size?: number | null;\n    /** @deprecated Use `size`. */\n    px?: number | null;\n  }>;\n',
    );
    expect(generated).toContain('  /** @deprecated Use `text`. */\n  readonly title: string;\n');
    // What the editor strikes through: TypeScript's suggestions marked deprecated (6385), the field reads and the argument.
    const internal = compiler as unknown as {
      program: {
        getSuggestionDiagnostics(
          file: string,
        ): readonly { code: number; reportsDeprecated?: boolean; pos: number; end: number }[];
      };
    };
    const struck = internal.program
      .getSuggestionDiagnostics(file)
      .filter((each) => each.reportsDeprecated)
      .map((each) => `${each.code} ${text.slice(each.pos, each.end)}@${each.pos}`);
    expect(struck).toEqual([
      `6385 title@${offsetOf('{ title }', 2)}`,
      `6385 title@${offsetOf('todo.title', 5)}`,
      `6385 label@${offsetOf('todo.label', 5)}`,
      `6385 done@${offsetOf('todo.done', 5)}`,
      `6385 px@${offsetOf('px: 24')}`,
      // Under tactiql-ignore too: the editor knows nothing of it.
      `6385 title@${text.indexOf('todo.title', offsetOf('tactiql-ignore')) + 5}`,
    ]);
  });

  it('notes each field the schema deprecates in the operations snapshot, and tactiql diff says a request that adds one and a field that is now', () => {
    const text = renderSnapshot(snapshotOf(compiler, compiler.check().operations));
    // An interface's field the interface does not deprecate: the types that do. A key field nothing reads too.
    expect(text.split('\n').filter((line) => line.includes('deprecated'))).toEqual([
      '    label  # deprecated on Todo · per item of items',
      '    done  # deprecated · per item of todos',
      '    label  # deprecated · per item of todos',
      '    title  # deprecated · per item of todos',
      '    login  # deprecated · key',
    ]);
    const base = { ref: 'origin/main', commit: '0123456789abcdef', mergeBase: true };
    // The same operations, before the schema deprecated anything.
    const before = parseSnapshot(
      text.replace(/  # deprecated(?: on Todo)? · /g, '  # ').replace(/  # deprecated(?: on Todo)?$/gm, ''),
    );
    const now = diffSnapshots(before, parseSnapshot(text));
    expect(formatDiff(now, base)).toBe(
      [
        'tactiql diff against origin/main (merge base 012345678): 1 operation changed.',
        '',
        'reads_PageQuery   src/reads.tsx › Page',
        '  ~ now deprecated on Todo: label   in items',
        '      read at src/reads.tsx › Label · from src/reads.tsx › Page `item`',
        '  ~ now deprecated: done   in todos',
        '      read at src/reads.tsx › Row · from src/reads.tsx › Page `todo`',
        '  ~ now deprecated: label   in todos',
        '      read at src/reads.tsx › Row · from src/reads.tsx › Page `todo`',
        '  ~ now deprecated: title   in todos',
        '      read at src/reads.tsx › Kept, src/reads.tsx › Row · from src/reads.tsx › Page `todo`',
        '  ~ now deprecated: login   in viewer',
        '',
      ].join('\n'),
    );
    expect(diffJson(now, base).counts.deprecated).toBe(5);
    // The other way, the schema no longer deprecating them, is no change: nothing more is fetched.
    expect(diffSnapshots(parseSnapshot(text), before).operations).toEqual([]);
    // Fields that came, and the deprecated ones in what came with them.
    const fewer = text
      .replace(/\n *#@[^\n]*\n *title  #[^\n]*/, '')
      .replace(/\n *#@[^\n]*\n *label  # deprecated on[^\n]*/, '')
      .replace(/\n  #@[^\n]*\n  viewer \{[\s\S]*?\n  \}/, '');
    const added = diffSnapshots(parseSnapshot(fewer), parseSnapshot(text));
    expect(formatDiff(added, base)).toBe(
      [
        'tactiql diff against origin/main (merge base 012345678): 1 operation changed.',
        '',
        'reads_PageQuery   src/reads.tsx › Page',
        '  + label (deprecated on Todo)   per item of items',
        '      read at src/reads.tsx › Label · from src/reads.tsx › Page `item`',
        '  + title (deprecated)   per item of todos',
        '      read at src/reads.tsx › Kept, src/reads.tsx › Row · from src/reads.tsx › Page `todo`',
        '  + viewer { login name } (deprecated: login)',
        '      read at src/reads.tsx › Page',
        '',
      ].join('\n'),
    );
    expect(added.operations[0]!.changes.map((change) => change.deprecated)).toEqual([
      ['label on Todo'],
      ['title'],
      ['login'],
    ]);
    // A new request: every deprecated field in it.
    const request = diffSnapshots({ ...before, operations: [] }, parseSnapshot(text));
    expect(formatDiff(request, base).split('\n')[3]).toBe(
      '  new request: items { id label } todos { avatar(px: 24) avatar(size: 24) done id label text title } viewer { login name } ' +
        '(deprecated: label on Todo, done, label, title, login)',
    );
  });

  it('finds the reads of a field from its member in the generated module or from a read, as why Type.field lists them', () => {
    const generated = join(root, 'src', 'graphql.ts');
    const types = readFileSync(generated, 'utf8');
    const member = (needle: string, after = 0) => {
      const index = types.indexOf(needle, after);
      if (index < 0) throw new Error(`no ${needle}`);
      return index + needle.length - 1;
    };
    /** A read as `line:column text (on Type) → where it lands`. */
    const places = (found: ReturnType<typeof readsAt>) =>
      found!.reads.map(
        (read) =>
          `${read.line}:${read.column} ${read.text} (on ${read.on}) → ${read.landsIn ? `${read.landsIn.kind} ${read.landsIn.name} in ${read.landsIn.file.slice(root.length + 1)}` : 'nothing'}`,
      );
    const title = readsAt(compiler, generated, member('  readonly title'))!;
    expect(title.fields).toEqual(['Todo.title']);
    expect(types.slice(title.start, title.end)).toBe('title');
    expect(places(title)).toEqual([
      '4:11 title (on Todo) → fragment reads_Row_todo in src/reads.tsx',
      '7:13 todo.title (on Todo) → fragment reads_Row_todo in src/reads.tsx',
      // Under tactiql-ignore TACTIQL1372: still a read.
      '16:19 todo.title (on Todo) → fragment reads_Kept_todo in src/reads.tsx',
    ]);
    // The same list as why Todo.title, and from a read of it in the code.
    expect(title.reads).toEqual(fieldReads(compiler, 'Todo.title'));
    const read = readsAt(compiler, file, offsetOf('todo.title', 5))!;
    expect(read.fields).toEqual(['Todo.title']);
    expect(text.slice(read.start, read.end)).toBe('todo.title');
    expect(read.reads).toEqual(title.reads);
    // Todo's label, read on Todo and through the interface Item; Note's label, through the interface only.
    const todoLabel = '7:34 todo.label (on Todo) → fragment reads_Row_todo in src/reads.tsx';
    const itemLabel = '20:22 item.label (on Item) → fragment reads_Label_item in src/reads.tsx';
    expect(
      places(readsAt(compiler, generated, member('  readonly label', types.indexOf('export type Todo = {')))),
    ).toEqual([todoLabel, itemLabel]);
    expect(
      places(readsAt(compiler, generated, member('  readonly label', types.indexOf('export type Note = {')))),
    ).toEqual([itemLabel]);
    // A read on the interface: its field on each type implementing it.
    expect(places(readsAt(compiler, file, offsetOf('item.label', 5)))).toEqual([todoLabel, itemLabel]);
    // A method member (a field with arguments), Query's.
    expect(readsAt(compiler, generated, member('  readonly todos'))!.fields).toEqual(['Query.todos']);
    // Nothing: an argument's member, the union alias of the interface, __typename, past the name, code that reads nothing.
    expect(readsAt(compiler, generated, member('    px'))).toBeUndefined();
    expect(readsAt(compiler, generated, member('export type Item'))).toBeUndefined();
    expect(readsAt(compiler, generated, member('  readonly __typename'))).toBeUndefined();
    expect(readsAt(compiler, generated, member('  readonly title: str'))).toBeUndefined();
    expect(readsAt(compiler, file, offsetOf('function Row'))).toBeUndefined();
    // What it read, it read in a frame.
    expect([...compiler.textReads().unattributed.keys()]).toEqual([]);
  });

  it('says in a hover that the field is deprecated, with the reason', () => {
    const hover = hoverAt(compiler, file, offsetOf('todo.title', 5))!;
    expect(hover.fields).toEqual(['Todo.title']);
    expect(hover.deprecated).toBe('Use `text`.');
    expect(hover.markdown).toBe(
      '**Todo.title** · in fragment `reads_Row_todo`\n\nDeprecated: Use `text`.\n\n- `reads_PageQuery` · unbounded todos',
    );
    expect(hoverAt(compiler, file, offsetOf('todo.text', 5))!.deprecated).toBeUndefined();
  });
});

describe("the config's diagnostics: 'error'", () => {
  it('takes any code, and on one that is already an error changes nothing, as off does', () => {
    expect(
      resolveConfig({ root, schema: 'schema.graphql', diagnostics: { TACTIQL1372: 'error', TACTIQL1342: 'off' } })
        .raised,
    ).toEqual(new Set(['TACTIQL1372']));
    // TACTIQL1001 is an error: 'error' and 'off' on it are accepted and change nothing.
    expect(resolveConfig({ root, schema: 'schema.graphql', diagnostics: { TACTIQL1001: 'error' } }).raised).toEqual(
      new Set(['TACTIQL1001']),
    );
    expect(() =>
      resolveConfig({ root, schema: 'schema.graphql', diagnostics: { TACTIQL1372: 'warn' as 'off' } }),
    ).toThrow(
      `tactiql: "diagnostics" sets TACTIQL1372 to "warn". The settings are 'off' and 'error': { TACTIQL1372: 'off' } leaves it out, { TACTIQL1372: 'error' } reports it as an error.`,
    );
  });
});
