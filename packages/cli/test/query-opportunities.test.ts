import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';

const cwd = join(import.meta.dirname, '../../../examples/todos');
function print(...args: string[]) {
  const result = spawnSync(process.execPath, [join(import.meta.dirname, '../bin/tactiql.js'), 'print', ...args], {
    cwd,
    encoding: 'utf8',
  });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

it(
  'reports matching roots and reader-specific lists without changing the selected queries',
  () => {
    const baseline = JSON.parse(print('--json'));
    expect(baseline).not.toHaveProperty('opportunities');
    const report = JSON.parse(print('--json', '--opportunities'));
    expect(report.operations).toEqual(baseline.operations);
    expect(report.diagnostics).toEqual(baseline.diagnostics);
    expect(report.opportunities.sharedRoots).toEqual(
      expect.arrayContaining([
        { field: 'todo(id: $id)', operations: ['details_todoDetailsQuery', 'pageQueries_todoCommentsQuery'] },
        { field: 'viewer', operations: ['TodoListQuery', 'useViewerQuery'] },
      ]),
    );
    const reader = {
      operation: 'details_todoDetailsQuery',
      readBy: ['TodoDetails_todoDetails'],
      otherReaders: ['TodoPage_todoDetails'],
    };
    expect(report.opportunities.readerLists).toEqual([
      {
        ...reader,
        sites: [
          {
            file: 'src/TodoDetails.tsx',
            line: 39,
            column: 44,
            kind: 'read',
            via: ['TodoDetails_todoDetails', 'TodoDetails_AuthorTodos_author'],
          },
        ],
        field: 'TodoConnection.edges',
        path: expect.stringMatching(/\.author\.todoPages_\w+\.edges$/),
      },
      {
        ...reader,
        sites: [
          {
            file: 'src/TodoDetails.tsx',
            line: 17,
            column: 15,
            kind: 'read',
            function: 'TodoDetails',
            via: reader.readBy,
          },
        ],
        field: 'Todo.comments(first: 5)',
        path: expect.stringMatching(/\.comments_\w+$/),
      },
    ]);
  },
  compileLimit(8),
);

it(
  'compares only the named operations and explains the trade-off in text output',
  () => {
    const report = JSON.parse(print('details_todoDetailsQuery', '--opportunities', '--fields', '--json'));
    expect(report.opportunities.sharedRoots).toEqual([]);
    expect(report.opportunities.readerLists).toHaveLength(2);
    expect(report.operations[0].fields.length).toBeGreaterThan(0);
    const text = print('details_todoDetailsQuery', 'pageQueries_todoCommentsQuery', '--opportunities');
    expect(text).toContain(
      'ask for todo(id: $id). Consider sharing a definition if the values, timing, cache policy and error boundaries agree.',
    );
    expect(text).toContain(
      'src/TodoDetails.tsx:39:44  read via TodoDetails_todoDetails -> TodoDetails_AuthorTodos_author',
    );
    expect(text).toContain(
      'fetches Todo.comments(first: 5) for TodoPage_todoDetails because TodoDetails_todoDetails reads it',
    );
  },
  compileLimit(8),
);

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-opportunities-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The --opportunities report of a project on the todos example's schema with these modules (the compiler fixture's types). */
function reportOf(name: string, files: Record<string, string>) {
  const dir = join(scratch, name);
  const fixture = join(import.meta.dirname, '../../compiler/test/fixtures/app');
  mkdirSync(join(dir, 'src'), { recursive: true });
  cpSync(join(fixture, 'tsconfig.json'), join(dir, 'tsconfig.json'));
  for (const file of ['jsx.d.ts', 'modules.d.ts', 'react.d.ts', 'runtime.d.ts', 'signals.d.ts'])
    cpSync(join(fixture, 'src', file), join(dir, 'src', file));
  cpSync(join(cwd, 'schema.graphql'), join(dir, 'schema.graphql'));
  writeFileSync(join(dir, 'tactiql.config.json'), JSON.stringify({ schema: 'schema.graphql', backend: 'typescript' }));
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, 'src', file), text);
  const result = spawnSync(
    process.execPath,
    [join(import.meta.dirname, '../bin/tactiql.js'), 'print', '--json', '--opportunities'],
    { cwd: dir, encoding: 'utf8' },
  );
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout).opportunities;
}

/** A component that starts `details` and reads what it destructures. */
const reader = (name: string, result: string, read: string) => `import { startQuery } from './graphql';
import { details } from './details';

export function ${name}({ id }: { id: string }) {
  const { ${result} } = startQuery(details, id);
  return <div>{${read}}</div>;
}
`;
const comments = 'todo?.comments({ first: 5 }).map((comment) => <p key={comment.id}>{comment.body}</p>)';

it(
  'counts a call site of a definition as one reader, whatever results it destructures: one component is no other reader of its list',
  () => {
    const report = reportOf('one-reader', {
      'details.ts':
        "import { defineQuery } from './graphql';\n\nexport const details = defineQuery((query, id: string) => ({ todo: query.todo({ id }), viewer: query.viewer }));\n",
      'Only.tsx': reader('Only', 'todo', comments),
    });
    expect(report).toEqual({ sharedRoots: [], readerLists: [] });
  },
  compileLimit(4),
);

it(
  "names as other readers the results other call sites read, not the reader's own other result nor a result nothing reads",
  () => {
    // As a route that selects one of two returned properties: each component destructures one result.
    const report = reportOf('two-results', {
      'details.ts':
        "import { defineQuery } from './graphql';\n\nexport const details = defineQuery((query, id: string) => {\n  const todo = query.todo({ id });\n  return { todo, author: todo?.author };\n});\n",
      'Comments.tsx': reader('Comments', 'todo', comments),
      'Byline.tsx': reader('Byline', 'author', 'author?.name'),
      'Title.tsx': reader('Title', 'todo', 'todo?.text'),
    });
    expect(report.readerLists).toEqual([
      {
        operation: 'detailsQuery',
        path: expect.stringMatching(/^todo_\w+\.comments_\w+$/),
        field: 'Todo.comments(first: 5)',
        readBy: ['Comments_details_todo'],
        sites: [
          {
            file: 'src/Comments.tsx',
            line: 6,
            column: 22,
            kind: 'read',
            function: 'Comments',
            via: ['Comments_details_todo'],
          },
        ],
        otherReaders: ['Byline_details_author', 'Title_details_todo'],
      },
    ]);
  },
  compileLimit(4),
);
