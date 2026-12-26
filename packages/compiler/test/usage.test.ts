/**
 * What an app fetches of a schema, for the API's owner (`schemaUsage`, `tactiql usage`), on fixtures/deprecated: each
 * field fetched with its reads and operations, through an interface too; the fields nothing fetches; the deprecated
 * ones in use; and, in a copy that hands data to JSON.stringify whole, the place that makes "unused" not known.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig, schemaUsage, UnknownType, type BackendName } from '../src/index.ts';
import { copyFixture } from './projectRuntime.ts';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'deprecated');
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-usage-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The fixture, with a module that hands the viewer to JSON.stringify whole (TACTIQL1351). */
function withDump(name: string): string {
  const root = join(scratch, name);
  copyFixture('deprecated', root);
  writeFileSync(
    join(root, 'src', 'dump.tsx'),
    [
      "import { startQuery } from './graphql';",
      '',
      'export function Dump() {',
      '  const query = startQuery();',
      '  return <pre>{JSON.stringify(query.viewer)}</pre>;',
      '}',
      '',
    ].join('\n'),
  );
  return root;
}

const PAGE = ['reads_PageQuery'];

describe.each<BackendName>(['typescript', 'tsrs'])('what the app fetches of the schema, on %s', (backend) => {
  let compiler: Compiler;
  let dumped: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(
      resolveConfig({ root: fixture, schema: 'schema.graphql', keys: { User: ['login'] }, backend }),
    );
    dumped = await Compiler.create(
      resolveConfig({ root: withDump(backend), schema: 'schema.graphql', keys: { User: ['login'] }, backend }),
    );
  }, compileLimit(2));
  afterAll(() => {
    compiler?.close();
    dumped?.close();
  });

  it('lists each field fetched with its reads, the fields nothing fetches, and the deprecated ones with every read', () => {
    const usage = schemaUsage(compiler);
    // Note is fetched where `items` selects Item's fields: an interface's types are covered too.
    expect(usage.types).toEqual(['Item', 'Note', 'Query', 'Todo', 'User']);
    const fetched = usage.fetched.map(
      ({ type, field, reads, modules, operations, key, deprecated }) =>
        `${type}.${field} ${reads}/${modules} ${operations.join()}${key ? ' key' : ''}${deprecated !== undefined ? ` deprecated: ${deprecated}` : ''}`,
    );
    expect(fetched).toEqual([
      // A read on the interface counts for each type that implements it, and theirs for it.
      'Item.id 3/1 reads_PageQuery',
      'Item.label 2/1 reads_PageQuery',
      'Note.id 1/1 reads_PageQuery',
      'Note.label 1/1 reads_PageQuery',
      'Query.items 1/1 reads_PageQuery',
      'Query.todos 2/1 reads_PageQuery',
      'Query.viewer 1/1 reads_PageQuery',
      'Todo.avatar 2/1 reads_PageQuery',
      'Todo.done 1/1 reads_PageQuery deprecated: No longer supported',
      'Todo.id 3/1 reads_PageQuery',
      'Todo.label 2/1 reads_PageQuery deprecated: Use `text`',
      'Todo.text 1/1 reads_PageQuery',
      // The read under tactiql-ignore counts: it is a read, only its warning is left out.
      'Todo.title 3/1 reads_PageQuery deprecated: Use `text`.',
      // Every User's key (keys: { User: ['login'] }), which nothing reads.
      'User.login 0/0 reads_PageQuery key deprecated: No longer supported',
      'User.name 1/1 reads_PageQuery',
    ]);
    expect(usage.unused).toEqual([
      { type: 'Todo', field: 'author' },
      { type: 'User', field: 'id' },
    ]);
    expect(
      usage.deprecated.map(
        ({ type, field, reads, key }) =>
          `${type}.${field}: ${reads.map((read) => `${read.line}:${read.column} ${read.text}`).join(', ')}${key ? ' (key)' : ''}`,
      ),
    ).toEqual([
      'Todo.done: 7:59 todo.done',
      // The read through the interface, where TACTIQL1372 warns too.
      'Todo.label: 7:34 todo.label, 20:22 item.label',
      'Todo.title: 4:11 title, 7:13 todo.title, 16:19 todo.title',
      'User.login:  (key)',
    ]);
    expect(usage.deprecated.every((entry) => entry.operations.join() === PAGE.join())).toBe(true);
    expect(usage.notKnown).toEqual([]);
    // Narrowed to types; one the schema does not have names the nearest.
    expect(schemaUsage(compiler, ['User']).fetched.map((entry) => entry.field)).toEqual(['login', 'name']);
    expect(() => schemaUsage(compiler, ['Usr'])).toThrow(UnknownType);
    expect(() => schemaUsage(compiler, ['Usr'])).toThrow(
      'The schema has no object type or interface "Usr". Did you mean "User"?',
    );
  });

  it('says where data goes that the compiler cannot follow, and which unused fields it may read', () => {
    const usage = schemaUsage(dumped);
    expect(usage.notKnown).toEqual([
      expect.objectContaining({
        file: join(scratch, backend, 'src', 'dump.tsx'),
        line: 5,
        code: 'TACTIQL1351',
        types: ['User'],
      }),
    ]);
    // User.id may be read by JSON.stringify: not known to be unused. Todo.author is none of its types.
    expect(usage.unused).toEqual([
      { type: 'Todo', field: 'author' },
      { type: 'User', field: 'id', mayBeReadAt: [0] },
    ]);
  });
});
