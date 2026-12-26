/**
 * `tactiql impact <next schema>`: what a proposed schema change does to the app, read by read. The fixture
 * (`fixtures/impact`) reads, writes and sends what `next.graphql` changes, one change per row: each row's text is exact.
 * Its reads are the lines `tactiql why Type.field` prints. A place the compiler cannot follow (TACTIQL1001, TACTIQL1352)
 * that carries a type whose field is removed makes that removal "may break", never safe. A manifest is read without a
 * config and without TypeScript, in a Node process of its own that fails if TypeScript loads; every other command runs in
 * this process, on one compiler per project. Each limit is the step's CPU alone: the fixture checks in under a second, so
 * every one is compileLimit's floor.
 */
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { runCli, shareCompilers } from './in-process.ts';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'tactiql.js');
const fixture = join(here, 'fixtures', 'impact');
const app = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'app');
/** Inside the repository, so that the generated module resolves `@tactiql/runtime`. */
const scratchRoot = join(here, '.scratch');
mkdirSync(scratchRoot, { recursive: true });
const roots: string[] = [];
const compilers = shareCompilers();
afterAll(() => {
  compilers.close();
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const SCHEMA = readFileSync(join(fixture, 'schema.graphql'), 'utf8');

/** A copy of the fixture project on a backend, in `dir` (made when not given). */
function project(backend: string, dir = realpathSync(mkdtempSync(join(scratchRoot, 'impact-')))): string {
  if (!roots.some((root) => dir.startsWith(root))) roots.push(dir);
  mkdirSync(join(dir, 'src'), { recursive: true });
  cpSync(join(fixture, 'src'), join(dir, 'src'), { recursive: true });
  copyFileSync(join(fixture, 'schema.graphql'), join(dir, 'schema.graphql'));
  copyFileSync(join(fixture, 'next.graphql'), join(dir, 'next.graphql'));
  copyFileSync(join(app, 'tsconfig.json'), join(dir, 'tsconfig.json'));
  for (const file of ['runtime.d.ts', 'modules.d.ts']) copyFileSync(join(app, 'src', file), join(dir, 'src', file));
  writeFileSync(
    join(dir, 'tactiql.config.json'),
    JSON.stringify({ schema: 'schema.graphql', snapshot: false, backend, keys: { Book: ['isbn'] } }),
  );
  return dir;
}

async function tactiql(cwd: string, args: readonly string[]) {
  const result = await runCli(cwd, [...args]);
  return { ...result, json: args.includes('--json') ? JSON.parse(result.stdout) : undefined };
}

/** `tactiql ...args` in a Node process of its own, started with `node` (a hook that watches what it loads). */
function tactiqlInNode(cwd: string, args: readonly string[], node: readonly string[]) {
  const result = spawnSync(process.execPath, [...node, bin, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    json: args.includes('--json') ? JSON.parse(result.stdout) : undefined,
  };
}

/** A change's lines in the text: its line, and the lines indented below it. */
function block(output: string, first: string): string {
  const lines = output.split('\n');
  const at = lines.findIndex((line) => line.startsWith(`  ${first}`));
  if (at < 0) return `(no line starting "  ${first}")`;
  const below = lines.slice(at + 1);
  const end = below.findIndex((line) => !line.startsWith('    '));
  return [lines[at], ...below.slice(0, end < 0 ? below.length : end)].join('\n');
}

/** Each row of the report: the change's first words, and its lines exactly. */
const ROWS: Record<string, string> = {
  // Breaking: a read field removed, every read and the request no read stands for, the insert value that writes it.
  'Todo.text removed': [
    '  Todo.text removed (Todo.title added, String!: a rename?) · 1 read, 3 requests, 1 write',
    '    src/reads.ts:7:64  todo.text  -> reads_todoTextsQuery data.todos_89f2eefc.text',
    '    reads_renameTodo_renameMutation data.rename.text  (src/reads.ts:37:9)  Cannot query field "text" on type "Todo".',
    '    reads_addTodo_addTodoMutation data.addTodo.text  (src/reads.ts:43:9)  Cannot query field "text" on type "Todo".',
    '    src/reads.ts:43:86  the insert value of reads_addTodo_addTodoMutation writes Todo.text',
  ].join('\n'),
  // An argument added as required: each call that does not pass it.
  'Query.search(first:)': [
    '  Query.search(first:) added, required (Int!) · 1 read, 1 request',
    '    src/reads.ts:15:23  startQuery().search({ text })  -> reads_foundQuery data.search_1a8b33e9',
  ].join('\n'),
  // An argument removed: each call that passes it.
  'Query.todos(status:) removed': [
    '  Query.todos(status:) removed · 2 reads, 2 requests',
    "    src/reads.ts:7:16  query.todos({ status: 'OPEN' })  -> reads_todoTextsQuery data.todos_89f2eefc",
    "    src/reads.ts:42:23  query.todos({ status: 'OPEN' })  -> reads_addTodoQuery data.todos_89f2eefc",
  ].join('\n'),
  // A member a union loses, which the code narrows to.
  'User is no longer a SearchResult': [
    '  User is no longer a SearchResult · 1 read, 1 request',
    '    src/reads.ts:15:95  result.name  -> reads_foundQuery data.search_1a8b33e9.name',
    '    reads_foundQuery data.search_1a8b33e9  (src/reads.ts:15:10)  Fragment cannot be spread here as objects of type "SearchResult" can never be of type "User".',
  ].join('\n'),
  // An enum value removed that a request sends, and the reads of fields of the enum.
  'Status.DONE removed': [
    '  Status.DONE removed · 1 read, 1 request',
    '    src/reads.ts:7:77  todo.status  -> reads_todoTextsQuery data.todos_89f2eefc.status',
    '    reads_close_setStatusMutation data.setStatus  (src/reads.ts:51:9)  Value "DONE" does not exist in "Status" enum.',
  ].join('\n'),
  // A key field the config's keys name: no read, the request that selects it as a key, and the config.
  'Book.isbn removed': [
    '  Book.isbn removed · 1 request, a key field',
    '    reads_bookTitlesQuery data.books.isbn  (src/reads.ts:19:10)  Cannot query field "isbn" on type "Book".',
    '    tactiql.config.json  the cache keys Book by isbn (keys.Book)',
  ].join('\n'),
  // An input field added as required: the mutation that sends the input.
  'TodoInput.priority added': [
    '  TodoInput.priority added, required (Int!) · 1 request; TypeScript reports the code that does not handle it once the schema module is generated',
    '    reads_addTodo_addTodoMutation data.addTodo  (src/reads.ts:43:9)  Expected value of type "TodoInput" to include required field "priority", found: { text: $text }.',
  ].join('\n'),
  // Fields named without a request path: an optimistic value (its mutation selects the field), an insert value, a patch,
  // and the optimistic value of a mutation that returns a scalar.
  'Todo.note removed': [
    '  Todo.note removed · 1 request',
    '    reads_renameTodo_renameMutation data.rename.note  (src/reads.ts:37:9)  Cannot query field "note" on type "Todo".',
  ].join('\n'),
  // The mutation selects what its insert value writes, so that its result takes the value's place.
  'Todo.tags removed': [
    '  Todo.tags removed · 1 request, 1 write',
    '    reads_addTodo_addTodoMutation data.addTodo.tags  (src/reads.ts:43:9)  Cannot query field "tags" on type "Todo".',
    '    src/reads.ts:43:86  the insert value of reads_addTodo_addTodoMutation writes Todo.tags',
  ].join('\n'),
  'Todo.archived removed': [
    '  Todo.archived removed · 1 write',
    '    src/reads.ts:47:9  the patch of reads_archiveAll_markDoneMutation writes Todo.archived',
  ].join('\n'),
  // A mutation that returns a scalar selects nothing for its optimistic value: what it writes is said all the same.
  'Todo.legacy removed': [
    '  Todo.legacy removed · 1 write',
    '    src/reads.ts:55:9  the optimistic value of reads_retire_archiveMutation writes Todo.legacy',
  ].join('\n'),
  // May break: nothing reads the field, but a place the compiler cannot follow carries its type.
  'Gadget.secret removed': [
    '  Gadget.secret removed · may be read at 1 place the compiler cannot follow',
    '    may be read at src/reads.ts:26:9  gadget  TACTIQL1352 "gadget" is Gadget data handed to "track" as its parameter "props", typed Record<string, unknown>, which lets it read any field, and the compiler cannot see which it reads: only the fields the code names are fetched, so a field it reads would be missing at run time.',
  ].join('\n'),
  'User.bio removed': [
    '  User.bio removed (User.avatar added, String: a rename?) · may be read at 1 place the compiler cannot follow',
    '    may be read at src/reads.ts:32:55  (JSON.parse(JSON.stringify(viewer)) as User).name  TACTIQL1001 Cannot tell where "(JSON.parse(JSON.stringify(viewer)) as User)" comes from: "viewer" passes through any here and comes back typed as User, so the fields read from it cannot be followed back to the query.',
  ].join('\n'),
  // Changes what it gets: a default, an enum value added, a field that may now be null, a scalar's type.
  'Query.todos(limit:) defaults': [
    '  Query.todos(limit:) defaults to 20 (was 10) · 3 reads',
    "    src/reads.ts:7:16  query.todos({ status: 'OPEN' })  -> reads_todoTextsQuery data.todos_89f2eefc",
    '    src/reads.ts:11:23  startQuery().todos()  -> reads_shortListQuery data.todos',
    "    src/reads.ts:42:23  query.todos({ status: 'OPEN' })  -> reads_addTodoQuery data.todos_89f2eefc",
  ].join('\n'),
  'Status.ARCHIVED added': [
    '  Status.ARCHIVED added · 1 read',
    '    src/reads.ts:7:77  todo.status  -> reads_todoTextsQuery data.todos_89f2eefc.status',
  ].join('\n'),
  'Todo.author: User! → User': [
    '  Todo.author: User! → User, may be null · 1 read; TypeScript reports the code that does not handle it once the schema module is generated',
    '    src/reads.ts:7:92  todo.author  -> reads_todoTextsQuery data.todos_89f2eefc.author',
  ].join('\n'),
  'User.name: String! → ID!': [
    '  User.name: String! → ID! · 4 reads, 1 write; TypeScript reports the code that does not handle it once the schema module is generated',
    '    src/reads.ts:7:99  todo.author.name  -> reads_todoTextsQuery data.todos_89f2eefc.author.name',
    '    src/reads.ts:15:95  result.name  -> reads_foundQuery data.search_1a8b33e9.name',
    '    src/reads.ts:32:55  (JSON.parse(JSON.stringify(viewer)) as User).name  -> not fetched: the compiler lost the data before this read (TACTIQL1001, pnpm exec tactiql check shows it)',
    '    src/reads.ts:43:179  query.viewer.name  -> reads_addTodoQuery data.viewer.name',
    '    src/reads.ts:43:137  the insert value of reads_addTodo_addTodoMutation writes User.name',
  ].join('\n'),
  // Newly deprecated, and read: said before the schema lands.
  'Query.openCount deprecated': [
    '  Query.openCount deprecated: Count todos({ status: OPEN }) instead. · 1 read',
    '    src/reads.ts:7:127  query.openCount  -> reads_todoTextsQuery data.openCount',
  ].join('\n'),
};

const HEADLINE =
  'Against schema.graphql: 11 changes break this app, 2 may break it, 4 change what it gets, 1 deprecates what it reads, 3 are safe.';
const SAFE = 'Safe: 1 removed that no request fetches (Book.blurb); 2 added.';

// One backend: impact compares two schemas over the reads, writes and requests the analysis gives, and prints them; that
// analysis, the places it cannot follow included, is compared on both backends by the compiler's tests.
describe.each(['typescript'])('tactiql impact on %s', (backend) => {
  let root = '';
  let text: Awaited<ReturnType<typeof tactiql>>;
  let json: Awaited<ReturnType<typeof tactiql>>;
  beforeAll(async () => {
    root = project(backend);
    text = await tactiql(root, ['impact', 'next.graphql']);
    json = await tactiql(root, ['impact', 'next.graphql', '--json']);
  }, compileLimit(1.5));

  it('says each change with what depends on it, in groups by what it does to the app', () => {
    expect(text.stderr).toBe('');
    expect(text.status).toBe(1);
    const lines = text.stdout.trimEnd().split('\n');
    expect(lines[0]).toBe(HEADLINE);
    expect(lines.filter((line) => /^\S/.test(line)).slice(1)).toEqual([
      'Breaking',
      'May break: read or written where the compiler cannot follow the data',
      'Changes what it gets',
      'Deprecated and read',
      SAFE,
      'Exit 1: --fail-on breaking.',
    ]);
    // Every change line is one of the rows below.
    expect(lines.filter((line) => /^ {2}\S/.test(line)).length).toBe(Object.keys(ROWS).length);
  });

  it.each(Object.entries(ROWS))('%s', (first, expected) => {
    expect(block(text.stdout, first)).toBe(expected);
  });

  it("gives the same in --json, with each change's kind, coordinate, severity and evidence", () => {
    expect(json.status).toBe(1);
    const report = json.json;
    expect(Object.keys(report)).toEqual([
      'version',
      'ok',
      'diagnostics',
      'against',
      'projects',
      'failOn',
      'requests',
      'counts',
      'changes',
      'safe',
      'current',
      'notKnown',
      'incomplete',
      'durationMs',
    ]);
    expect(report).toMatchObject({
      ok: false,
      against: ['schema.graphql'],
      projects: [{ config: 'tactiql.config.json', schema: ['schema.graphql'] }],
      failOn: 'breaking',
      requests: 12,
      current: [],
      incomplete: true,
    });
    expect(report.counts).toEqual({ breaking: 11, unknown: 2, meaning: 4, deprecated: 1, safe: 3 });
    expect(report.safe).toEqual({ removedUnread: ['Book.blurb'], added: 2, other: 0 });
    const byCoordinate = Object.fromEntries(
      report.changes.map((change: { kind: string; coordinate: string; severity: string }) => [
        `${change.kind} ${change.coordinate}`,
        change.severity,
      ]),
    );
    expect(byCoordinate).toEqual({
      'field-removed Book.isbn': 'breaking',
      'argument-added Query.search(first:)': 'breaking',
      'argument-removed Query.todos(status:)': 'breaking',
      'member-removed SearchResult': 'breaking',
      'enum-value-removed Status.DONE': 'breaking',
      'field-removed Todo.archived': 'breaking',
      'field-removed Todo.legacy': 'breaking',
      'field-removed Todo.note': 'breaking',
      'field-removed Todo.tags': 'breaking',
      'field-removed Todo.text': 'breaking',
      'input-field-added TodoInput.priority': 'breaking',
      'field-removed Gadget.secret': 'unknown',
      'field-removed User.bio': 'unknown',
      'argument-default Query.todos(limit:)': 'meaning',
      'enum-value-added Status.ARCHIVED': 'meaning',
      'field-nullable Todo.author': 'meaning',
      'field-type User.name': 'meaning',
      'field-deprecated Query.openCount': 'deprecated',
      'field-removed Book.blurb': 'safe',
      'field-added Todo.title': 'safe',
      'field-added User.avatar': 'safe',
    });
    const text = report.changes.find((change: { coordinate: string }) => change.coordinate === 'Todo.text');
    expect(text).toMatchObject({
      kind: 'field-removed',
      type: 'Todo',
      field: 'text',
      change: 'Todo.text removed (Todo.title added, String!: a rename?)',
      note: '1 read, 3 requests, 1 write',
    });
    expect(
      text.reads.map(
        (read: { file: string; line: number; column: number; on: string; field: string }) =>
          `${read.file}:${read.line}:${read.column} ${read.on}.${read.field}`,
      ),
    ).toEqual(['src/reads.ts:7:64 Todo.text']);
    expect(text.requests).toEqual([
      {
        operation: 'reads_renameTodo_renameMutation',
        path: ['rename', 'text'],
        message: 'Cannot query field "text" on type "Todo".',
        at: { file: 'src/reads.ts', line: 37, column: 9 },
      },
      {
        operation: 'reads_addTodo_addTodoMutation',
        path: ['addTodo', 'text'],
        message: 'Cannot query field "text" on type "Todo".',
        at: { file: 'src/reads.ts', line: 43, column: 9 },
      },
    ]);
    expect(text.mentions).toEqual([
      {
        kind: 'insert',
        file: 'src/reads.ts',
        line: 43,
        column: 86,
        text: 'the insert value of reads_addTodo_addTodoMutation writes Todo.text',
      },
    ]);
    const author = report.changes.find((change: { coordinate: string }) => change.coordinate === 'Todo.author');
    expect(author.typescript).toBe(true);
    const secret = report.changes.find((change: { coordinate: string }) => change.coordinate === 'Gadget.secret');
    expect(secret.notKnown).toEqual([
      expect.objectContaining({ file: 'src/reads.ts', line: 26, column: 9, code: 'TACTIQL1352', types: ['Gadget'] }),
    ]);
  });

  it(
    'prints each read as tactiql why Type.field prints it',
    async () => {
      // For each change whose reads it lists: the field asked about (an enum's or a member's: the field each read is of).
      const report = json.json;
      const asked = new Map<string, Set<string>>();
      for (const change of report.changes as {
        type?: string;
        field?: string;
        kind: string;
        reads: { on: string; field: string; line: number; column: number }[];
      }[]) {
        for (const read of change.reads) {
          const coordinate =
            change.type && change.field && !change.kind.startsWith('enum-')
              ? `${change.type}.${change.field}`
              : `${read.on}.${read.field}`;
          (asked.get(coordinate) ?? asked.set(coordinate, new Set()).get(coordinate)!).add(
            `src/reads.ts:${read.line}:${read.column}  `,
          );
        }
      }
      const readLines = text.stdout
        .split('\n')
        .filter((line) => line.startsWith('    src/') && line.includes('  -> '))
        .map((line) => line.slice(4));
      const why = new Map<string, string[]>();
      for (const coordinate of asked.keys())
        why.set(coordinate, (await tactiql(root, ['why', coordinate])).stdout.split('\n'));
      expect(readLines.length).toBe(16);
      for (const line of readLines) {
        const coordinates = [...asked]
          .filter(([, places]) => [...places].some((place) => line.startsWith(place)))
          .map(([coordinate]) => coordinate);
        expect(
          coordinates.some((coordinate) => why.get(coordinate)!.includes(line)),
          line,
        ).toBe(true);
      }
    },
    compileLimit(4.9),
  );

  it(
    'exits 1 at the --fail-on level or worse, 0 below it, 2 for a schema it cannot read or a level it does not know',
    async () => {
      // A change that only makes a field nullable and one that deprecates: what the app gets, and what it reads.
      writeFileSync(
        join(root, 'meaning.graphql'),
        SCHEMA.replace('  author: User!\n', '  author: User\n').replace(
          '  openCount: Int!\n',
          '  openCount: Int! @deprecated(reason: "Gone soon.")\n',
        ),
      );
      writeFileSync(
        join(root, 'deprecated.graphql'),
        SCHEMA.replace('  openCount: Int!\n', '  openCount: Int! @deprecated(reason: "Gone soon.")\n'),
      );
      const meaning = await tactiql(root, ['impact', 'meaning.graphql']);
      expect(meaning.status).toBe(0);
      expect(meaning.stdout.split('\n')[0]).toBe(
        'Against schema.graphql: 0 changes break this app, 1 changes what it gets, 1 deprecates what it reads, 0 are safe.',
      );
      expect((await tactiql(root, ['impact', 'meaning.graphql', '--fail-on', 'meaning'])).status).toBe(1);
      expect((await tactiql(root, ['impact', 'deprecated.graphql', '--fail-on', 'meaning'])).status).toBe(0);
      expect((await tactiql(root, ['impact', 'deprecated.graphql', '--fail-on', 'deprecated'])).status).toBe(1);
      const same = await tactiql(root, ['impact', 'schema.graphql']);
      expect([same.status, same.stdout]).toEqual([
        0,
        'Against schema.graphql: 0 changes break this app, 0 change what it gets, 0 are safe.\n',
      ]);
      const level = await tactiql(root, ['impact', 'next.graphql', '--fail-on', 'risky']);
      expect([level.status, level.stderr]).toEqual([
        2,
        expect.stringContaining('--fail-on risky: give one of breaking, meaning, deprecated'),
      ]);
      const missing = await tactiql(root, ['impact', 'nowhere.graphql']);
      expect([missing.status, missing.stderr]).toEqual([
        2,
        expect.stringContaining('cannot read the schema file nowhere.graphql: no such file'),
      ]);
      expect((await tactiql(root, ['impact'])).status).toBe(2);
    },
    compileLimit(4.3),
  );

  it(
    'makes one report of several projects on one schema, each line naming its project, and says when their schemas differ',
    async () => {
      const parent = realpathSync(mkdtempSync(join(scratchRoot, 'impact-mono-')));
      roots.push(parent);
      project(backend, join(parent, 'web'));
      project(backend, join(parent, 'admin'));
      copyFileSync(join(fixture, 'next.graphql'), join(parent, 'next.graphql'));
      const both = await tactiql(parent, [
        'impact',
        'next.graphql',
        '--project',
        'web/tactiql.config.json',
        '--project',
        'admin/tactiql.config.json',
      ]);
      expect(both.status).toBe(1);
      expect(both.stdout.split('\n')[0]).toBe(
        'Against web/schema.graphql, admin/schema.graphql (web, admin): 11 changes break these apps, 2 may break them, 4 change what they get, 1 deprecates what they read, 3 are safe.',
      );
      expect(block(both.stdout, 'Todo.tags removed')).toBe(
        [
          '  Todo.tags removed · web: 1 request, 1 write; admin: 1 request, 1 write',
          '    web: reads_addTodo_addTodoMutation data.addTodo.tags  (src/reads.ts:43:9)  Cannot query field "tags" on type "Todo".',
          '    web: src/reads.ts:43:86  the insert value of reads_addTodo_addTodoMutation writes Todo.tags',
          '    admin: reads_addTodo_addTodoMutation data.addTodo.tags  (src/reads.ts:43:9)  Cannot query field "tags" on type "Todo".',
          '    admin: src/reads.ts:43:86  the insert value of reads_addTodo_addTodoMutation writes Todo.tags',
        ].join('\n'),
      );
      // The admin app's schema has a field the web app's has not: each is compared against its own.
      writeFileSync(
        join(parent, 'admin', 'schema.graphql'),
        SCHEMA.replace('  legacy: String\n', '  legacy: String\n  audit: String\n'),
      );
      // The compilers this file keeps hold the schema they read: the next command reads it again.
      compilers.close();
      const differ = await tactiql(parent, [
        'impact',
        'next.graphql',
        '--project',
        'web/tactiql.config.json',
        '--project',
        'admin/tactiql.config.json',
        '--json',
      ]);
      expect(differ.json.schemasDiffer).toEqual(['web', 'admin']);
      // What is not known names its project too, as each change does.
      expect(new Set(differ.json.notKnown.map((site: { project: string }) => site.project))).toEqual(
        new Set(['web', 'admin']),
      );
      const audit = differ.json.changes.find((change: { coordinate: string }) => change.coordinate === 'Todo.audit');
      expect(audit).toMatchObject({ kind: 'field-removed', severity: 'safe' });
      const text = await tactiql(parent, [
        'impact',
        'next.graphql',
        '--project',
        'web/tactiql.config.json',
        '--project',
        'admin/tactiql.config.json',
      ]);
      expect(text.stdout.split('\n')[1]).toBe(
        'The projects read different schemas: each is compared against its own (web, admin).',
      );
    },
    compileLimit(3.1),
  );

  it(
    'calls a removal "may break", never safe, where an optimistic value the compiler refused may write it',
    async () => {
      // A spread hides which fields the object gets (TACTIQL1070): it may be any type's, as its __typename may be.
      const refused = project(backend);
      writeFileSync(
        join(refused, 'src', 'refused.ts'),
        [
          "import { startMutation } from './graphql';",
          '',
          'export async function restore(id: string, rest: { legacy: string | null }) {',
          "  await startMutation().archive({ id }, { optimistic: { __typename: 'Todo', id, ...rest } });",
          '}',
          '',
        ].join('\n'),
      );
      const result = await tactiql(refused, ['impact', 'next.graphql', '--json']);
      const blurb = result.json.changes.find((change: { coordinate: string }) => change.coordinate === 'Book.blurb');
      expect(blurb).toMatchObject({
        severity: 'unknown',
        note: 'may be written at 1 place the compiler cannot follow',
      });
      expect(blurb.notKnown).toEqual([
        {
          file: 'src/refused.ts',
          line: 4,
          column: 55,
          text: "{ __typename: 'Todo', id, ...rest }",
          code: 'TACTIQL1070',
          writes: true,
          message: expect.stringMatching(
            /^the optimistic value of refused_restore_archiveMutation, refused: Write the fields of the Todo in the optimistic value of archive\(\) one by one instead of spreading "rest"/,
          ),
          types: ['Book', 'Gadget', 'Query', 'Todo', 'User'],
        },
      ]);
      expect(result.json.safe.removedUnread).toEqual([]);
    },
    compileLimit(0.7),
  );
});

describe('tactiql impact --manifest', () => {
  let dir = '';
  let manifest = '';
  beforeAll(async () => {
    // The fixture has errors on purpose (the places the compiler cannot follow), which `tactiql persist` refuses: the
    // manifest is what it would write, { id: document }, from `print --json`.
    const root = project('typescript');
    const printed = (await tactiql(root, ['print', '--json'])).json as {
      operations: { id: string; document: string }[];
    };
    manifest = JSON.stringify(
      Object.fromEntries(printed.operations.map((operation) => [operation.id, operation.document])),
      null,
      2,
    );
    dir = realpathSync(mkdtempSync(join(scratchRoot, 'impact-manifest-')));
    roots.push(dir);
  }, compileLimit(0.6));

  /** A hook that fails the run when anything loads TypeScript (or tsrs). */
  const noTypeScript = () => {
    const hook = join(dir, '..', `no-typescript-${process.pid}.mjs`);
    writeFileSync(
      hook,
      `import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent('export async function resolve(specifier, context, next) { if (/^(typescript|tsrs)(\\\\/|$)/.test(specifier)) throw new Error("TypeScript was loaded: " + specifier); return next(specifier, context); }'));
`,
    );
    roots.push(hook);
    return ['--import', hook];
  };

  it('reads the documents of a released build against the next schema, in a directory with no config and no TypeScript', () => {
    const only = join(dir, 'only');
    mkdirSync(only);
    copyFileSync(join(fixture, 'schema.graphql'), join(only, 'current.graphql'));
    copyFileSync(join(fixture, 'next.graphql'), join(only, 'next.graphql'));
    writeFileSync(join(only, 'persisted-operations.json'), manifest);
    const result = tactiqlInNode(
      only,
      ['impact', 'next.graphql', '--manifest', 'persisted-operations.json', '--schema', 'current.graphql'],
      noTypeScript(),
    );
    expect(result.stderr).toBe('');
    expect(result.status).toBe(1);
    const lines = result.stdout.split('\n');
    expect(lines[0]).toBe(
      'Against current.graphql: 9 changes break these requests, 4 change what they get, 1 deprecates what they read, 7 are safe.',
    );
    const id = (operation: string) =>
      Object.entries(JSON.parse(manifest) as Record<string, string>)
        .find(([, document]) => document.includes(` ${operation}`))![0]
        .slice(0, 12);
    expect(block(result.stdout, 'Todo.text removed')).toBe(
      [
        '  Todo.text removed (Todo.title added, String!: a rename?) · 3 requests',
        `    reads_todoTextsQuery data.todos_89f2eefc.text  (id ${id('reads_todoTextsQuery')})  Cannot query field "text" on type "Todo".`,
        `    reads_renameTodo_renameMutation data.rename.text  (id ${id('reads_renameTodo_renameMutation')})  Cannot query field "text" on type "Todo".`,
        `    reads_addTodo_addTodoMutation data.addTodo.text  (id ${id('reads_addTodo_addTodoMutation')})  Cannot query field "text" on type "Todo".`,
      ].join('\n'),
    );
    // No source: no code for TypeScript to report, so no word of it.
    expect(block(result.stdout, 'Todo.author: User! → User')).toBe(
      [
        '  Todo.author: User! → User, may be null · 2 requests',
        '    fetched by reads_addTodo_addTodoMutation, reads_todoTextsQuery',
      ].join('\n'),
    );
    // Without the source, no read, no write, no place the compiler cannot follow: what a request fetches only.
    expect(result.stdout).not.toContain('Gadget.secret removed ·');
    expect(block(result.stdout, 'Todo.tags removed')).toBe(
      [
        '  Todo.tags removed · 1 request',
        `    reads_addTodo_addTodoMutation data.addTodo.tags  (id ${id('reads_addTodo_addTodoMutation')})  Cannot query field "tags" on type "Todo".`,
      ].join('\n'),
    );
  });

  it('reads a manifest an older version wrote as GraphQL text: named fragments, an anonymous query, no __typename', () => {
    const old = join(dir, 'old');
    mkdirSync(old);
    copyFileSync(join(fixture, 'schema.graphql'), join(old, 'current.graphql'));
    copyFileSync(join(fixture, 'next.graphql'), join(old, 'next.graphql'));
    writeFileSync(
      join(old, 'old.json'),
      JSON.stringify({
        a1: 'query OldList { todos(limit: 5) { id status ...Row } }\nfragment Row on Todo { text note }',
        b2: '{ viewer { id bio } }',
        c3: 'query Broken { todos { id gone } }',
      }),
    );
    const result = tactiqlInNode(
      old,
      ['impact', 'next.graphql', '--manifest', 'old.json', '--schema', 'current.graphql', '--json'],
      noTypeScript(),
    );
    expect(result.status).toBe(1);
    const requests = (coordinate: string) =>
      result.json.changes.find((change: { coordinate: string }) => change.coordinate === coordinate)?.requests;
    expect(requests('Todo.text')).toEqual([
      { operation: 'OldList', path: ['todos', 'text'], message: 'Cannot query field "text" on type "Todo".', id: 'a1' },
    ]);
    expect(requests('Todo.note')).toEqual([
      { operation: 'OldList', path: ['todos', 'note'], message: 'Cannot query field "note" on type "Todo".', id: 'a1' },
    ]);
    expect(requests('User.bio')).toEqual([
      {
        operation: 'operation b2',
        path: ['viewer', 'bio'],
        message: 'Cannot query field "bio" on type "User".',
        id: 'b2',
      },
    ]);
    // An enum value gone from what a request fetches: no request fails, but it may get something else.
    const done = result.json.changes.find((change: { coordinate: string }) => change.coordinate === 'Status.DONE');
    expect(done).toMatchObject({ severity: 'meaning', requests: [{ operation: 'OldList', fetches: true }] });
    expect(done.typescript).toBeUndefined();
    // What fails against the current schema already is no effect of this change.
    expect(result.json.current).toEqual([
      {
        source: 'old.json',
        operation: 'Broken',
        path: ['todos', 'gone'],
        message: 'Cannot query field "gone" on type "Todo".',
        id: 'c3',
        deployed: true,
      },
    ]);
    expect(JSON.stringify(result.json.changes)).not.toContain('"gone"');
  });

  it('counts requests, not their errors, in the sentence of those that fail already', () => {
    const failing = join(dir, 'failing');
    mkdirSync(failing);
    copyFileSync(join(fixture, 'schema.graphql'), join(failing, 'current.graphql'));
    copyFileSync(join(fixture, 'next.graphql'), join(failing, 'next.graphql'));
    writeFileSync(join(failing, 'old.json'), JSON.stringify({ c3: 'query Broken { todos { id gone lost } }' }));
    const result = tactiqlInNode(
      failing,
      ['impact', 'next.graphql', '--manifest', 'old.json', '--schema', 'current.graphql'],
      noTypeScript(),
    );
    expect(result.stdout).toContain(
      '1 deployed request already fails against the current schema: an earlier change broke it, not this one.',
    );
  });

  it(
    'beside the source: says the requests deployed builds still send that the code no longer does',
    async () => {
      const root = project('typescript');
      writeFileSync(join(root, 'old.json'), JSON.stringify({ a1: 'query OldList { todos(limit: 5) { id note } }' }));
      const result = await tactiql(root, ['impact', 'next.graphql', '--manifest', 'old.json']);
      expect(block(result.stdout, 'Todo.note removed')).toBe(
        [
          '  Todo.note removed · .: 1 request; old.json: 1 request',
          '    .: reads_renameTodo_renameMutation data.rename.note  (src/reads.ts:37:9)  Cannot query field "note" on type "Todo".',
          '    old.json: OldList data.todos.note  (id a1, deployed only)  Cannot query field "note" on type "Todo".',
        ].join('\n'),
      );
    },
    compileLimit(0.9),
  );

  it('says what it needs when the manifest is not one', async () => {
    writeFileSync(join(dir, 'bad.json'), '[1, 2]');
    copyFileSync(join(fixture, 'schema.graphql'), join(dir, 'current.graphql'));
    copyFileSync(join(fixture, 'next.graphql'), join(dir, 'next.graphql'));
    const result = await tactiql(dir, [
      'impact',
      'next.graphql',
      '--manifest',
      'bad.json',
      '--schema',
      'current.graphql',
    ]);
    expect([result.status, result.stderr]).toEqual([
      2,
      expect.stringContaining('--manifest bad.json is not a manifest: it maps ids to documents'),
    ]);
  });
});

it(
  "the CLI guide's tactiql impact sample is what the command prints in the todos example",
  async () => {
    const repo = join(here, '..', '..', '..');
    const todos = join(repo, 'examples', 'todos');
    const guide = readFileSync(join(repo, 'docs', 'guide', 'cli.md'), 'utf8');
    const sample = /```\n\$ tactiql impact next\.graphql\n([\s\S]*?)```/.exec(guide);
    expect(sample, 'docs/guide/cli.md shows tactiql impact next.graphql').not.toBeNull();
    // The change the guide describes: Comment.body renamed to text, Comment.author nullable, openCount deprecated.
    const schema = readFileSync(join(todos, 'schema.graphql'), 'utf8');
    const next = schema
      .replace('  body: String!\n  author: User!', '  text: String!\n  author: User')
      .replace('  openCount: Int!', '  openCount: Int! @deprecated(reason: "Count todos(status: OPEN) instead.")');
    expect(next).not.toBe(schema);
    const dir = realpathSync(mkdtempSync(join(scratchRoot, 'impact-guide-')));
    roots.push(dir);
    writeFileSync(join(dir, 'next.graphql'), next);
    const result = await tactiql(todos, ['impact', join(dir, 'next.graphql')]);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(1);
    expect(result.stdout).toBe(sample![1]);
  },
  compileLimit(2.6),
);
