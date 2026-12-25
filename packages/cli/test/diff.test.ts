/**
 * The operations snapshot from the command line: `codegen` writes it (`--snapshot` the first
 * time), `check` of the whole project fails on a stale one (TACTIQL1340) and on one the config
 * asks for that is missing (TACTIQL1341), and notes once that a project without one can have
 * it; `diff` reads the base's with git show and says what the working tree's change costs;
 * `init` turns it on for a new project and says so. Each runs in a git repository of its own.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { linkRuntime } from '../../compiler/test/projectRuntime.ts';
import { runCli } from './in-process.ts';
import { LIST_ITEM_COST } from '@tactiql/compiler';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'app');
/** Inside the repository, so that the generated module resolves `@tactiql/runtime`. */
const scratchRoot = join(here, '.scratch');
mkdirSync(scratchRoot, { recursive: true });
const scratch = realpathSync(mkdtempSync(join(scratchRoot, 'diff-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Each command in this process, on a compiler of its own, as a process of its own would run it. */
async function tactiql(cwd: string, ...args: string[]) {
  const result = await runCli(cwd, args);
  return { ...result, json: args.includes('--json') ? JSON.parse(result.stdout) : undefined };
}

function git(cwd: string, ...args: string[]) {
  const result = spawnSync(
    'git',
    ['-c', 'user.name=tactiql', '-c', 'user.email=tactiql@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8' },
  );
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}

const DETAILS = `import type { Todo } from './graphql';

export function Details({ todo }: { todo: Todo | undefined }) {
  if (!todo) return null;
  return <p>{todo.text}</p>;
}
`;

const FILES: Record<string, string> = {
  'src/List.tsx': `import { startQuery, type Todo } from './graphql';
import { Details } from './Details';

export function Row({ todo }: { todo: Todo }) {
  return <li>{todo.text}</li>;
}

export function List({ selected }: { selected: string }) {
  const todos = startQuery().todos({ limit: 50 });
  return (
    <ul>
      {todos.map((todo) => <Row key={todo.id} todo={todo} />)}
      <Details todo={todos.find((todo) => todo.id === selected)} />
    </ul>
  );
}
`,
  'src/Details.tsx': DETAILS,
  'src/Add.tsx': `import { startMutation } from './graphql';

export function Add() {
  const mutation = startMutation();
  return <button onClick={async () => console.log((await mutation.addTodo({ text: 'x' })).id)}>Add</button>;
}
`,
};

/** A project in a git repository of its own, on branch main, with the config given and the schema module (no snapshot). */
async function project(name: string, config: object = { schema: 'schema.graphql' }): Promise<string> {
  const root = join(scratch, name);
  mkdirSync(join(root, 'src'), { recursive: true });
  copyFileSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
  copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
  for (const file of ['jsx.d.ts', 'modules.d.ts', 'runtime.d.ts'])
    copyFileSync(join(fixture, 'src', file), join(root, 'src', file));
  for (const [file, text] of Object.entries(FILES)) writeFileSync(join(root, file), text);
  // The schema module first, then the config the test is about.
  writeFileSync(join(root, 'tactiql.config.json'), JSON.stringify({ schema: 'schema.graphql', snapshot: false }));
  expect((await tactiql(root, 'codegen')).status).toBe(0);
  writeFileSync(join(root, 'tactiql.config.json'), JSON.stringify(config));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  return root;
}

const SNAPSHOT = 'tactiql.operations.graphql';

describe('the snapshot in codegen and check', () => {
  it(
    'an upgrading project: check passes and says the one command; codegen --snapshot writes it, codegen keeps it, check fails when it is stale',
    async () => {
      const root = await project('upgrade');
      const before = await tactiql(root, 'check');
      expect(before.status).toBe(0);
      const note = `Note: no operations snapshot: "pnpm exec tactiql codegen --snapshot" writes ${SNAPSHOT}`;
      expect(before.stderr).toContain(note);
      expect((await tactiql(root, 'check', '--json')).json.notes).toEqual([
        expect.stringContaining('"pnpm exec tactiql codegen --snapshot" writes'),
      ]);
      // Only a check of the whole project: a module checked alone says nothing about it.
      expect((await tactiql(root, 'check', 'src/List.tsx')).stderr).not.toContain('Note:');
      // codegen without --snapshot writes none.
      expect((await tactiql(root, 'codegen')).stdout).not.toContain(SNAPSHOT);

      const first = await tactiql(root, 'codegen', '--snapshot');
      expect(first.stdout).toContain(`Wrote ${SNAPSHOT}\n`);
      const text = readFileSync(join(root, SNAPSHOT), 'utf8');
      // Places, not lines: the module and the function around the code.
      expect(text).toContain('# ListQuery · query · src/List.tsx › List · id ');
      // Read in a row and in the panel given one todo: from the row, which is why every todo has it.
      expect(text).toContain(
        '    #@ read at src/Details.tsx › Details, src/List.tsx › Row · from src/List.tsx › List `todo`\n    text  # per item of todos(limit: 50)\n',
      );
      // Kept from now on: the file is there.
      expect((await tactiql(root, 'codegen')).stdout).toContain(`Up to date: ${SNAPSHOT}\n`);
      expect((await tactiql(root, 'check')).stderr).not.toContain('Note:');
      expect((await tactiql(root, 'codegen', '--check')).status).toBe(0);

      // A read added without codegen: check fails, naming the command; codegen --check too, writing nothing.
      writeFileSync(join(root, 'src', 'Details.tsx'), DETAILS.replace('{todo.text}', '{todo.text}{todo.done}'));
      const stale = await tactiql(root, 'check', '--json');
      expect(stale.status).toBe(1);
      expect(stale.json.diagnostics).toEqual([
        expect.objectContaining({
          code: 'TACTIQL1340',
          file: SNAPSHOT,
          topic: 'costs',
          recipe: expect.objectContaining({ id: 'run-codegen' }),
        }),
      ]);
      expect(stale.json.diagnostics[0].message).toContain('Run "pnpm exec tactiql codegen" and commit it');
      expect((await tactiql(root, 'check', 'src/Details.tsx')).status).toBe(0);
      const ci = await tactiql(root, 'codegen', '--check', '--json');
      expect(ci.status).toBe(1);
      expect(ci.json.stale).toEqual([SNAPSHOT]);
      expect(readFileSync(join(root, SNAPSHOT), 'utf8')).toBe(text);
      // codegen: one line added for the read, and the one above it that says where.
      expect((await tactiql(root, 'codegen')).stdout).toContain(`Wrote ${SNAPSHOT}\n`);
      const added = readFileSync(join(root, SNAPSHOT), 'utf8')
        .split('\n')
        .filter((line) => !text.split('\n').includes(line));
      // addTodo's response carries nothing for it: the list it inserts into holds the new todo, and
      // a list is asked again for an insert, not given the fields of other queries.
      expect(added).toEqual([
        expect.stringMatching(/^# ListQuery · query · src\/List\.tsx › List · id \w{12}$/),
        '    #@ read at src/Details.tsx › Details · from src/List.tsx › List `todos.find((todo) => todo.id === selected)`',
        '    done  # per item of todos(limit: 50)',
      ]);
      expect((await tactiql(root, 'check')).status).toBe(0);

      // A merge conflict in it: codegen writes it again without reading it.
      writeFileSync(join(root, SNAPSHOT), `<<<<<<< HEAD\n${text}=======\n${text}>>>>>>> other\n`);
      expect((await tactiql(root, 'check')).status).toBe(1);
      expect((await tactiql(root, 'codegen')).status).toBe(0);
      expect((await tactiql(root, 'check')).status).toBe(0);
    },
    compileLimit(6),
  );

  it(
    'a config that asks for it: missing is TACTIQL1341 at the config; snapshot: false is neither kept nor noted',
    async () => {
      const root = await project('asked', { schema: 'schema.graphql', snapshot: true });
      const missing = await tactiql(root, 'check', '--json');
      expect(missing.status).toBe(1);
      expect(missing.json.diagnostics).toEqual([
        expect.objectContaining({ code: 'TACTIQL1341', file: 'tactiql.config.json', topic: 'costs' }),
      ]);
      expect((await tactiql(root, 'codegen')).stdout).toContain(`Wrote ${SNAPSHOT}\n`);
      expect((await tactiql(root, 'check')).status).toBe(0);

      const off = await project('off', { schema: 'schema.graphql', snapshot: false });
      const checked = await tactiql(off, 'check');
      expect(checked.status).toBe(0);
      expect(checked.stderr).not.toContain('Note:');
      expect((await tactiql(off, 'codegen', '--snapshot')).status).toBe(2);
    },
    compileLimit(2),
  );

  it(
    'a project with errors: codegen leaves the snapshot as it is and says why; check reports the errors, not the snapshot',
    async () => {
      const root = await project('errors', { schema: 'schema.graphql', snapshot: 'ops/operations.graphql' });
      expect((await tactiql(root, 'codegen')).stdout).toContain('Wrote ops/operations.graphql\n');
      // Schema data handed to code out of sight that takes a todo: TACTIQL1007.
      writeFileSync(
        join(root, 'src', 'Details.tsx'),
        `declare function show(todo: Todo): string;\n${DETAILS.replace('{todo.text}', '{show(todo)}')}`,
      );
      const codegen = await tactiql(root, 'codegen');
      expect(codegen.status).toBe(0);
      expect(codegen.stderr).toContain('Not written: ops/operations.graphql: the project has errors');
      const check = await tactiql(root, 'check', '--json');
      expect(check.json.diagnostics.map((diagnostic: { code: string }) => diagnostic.code)).not.toContain(
        'TACTIQL1340',
      );
    },
    compileLimit(2),
  );

  it(
    "check --fix applies TACTIQL1340's fix: it writes the snapshot as codegen does, says so and exits 0; a missing one (TACTIQL1341) has no fix and names the command",
    async () => {
      const root = await project('fix', { schema: 'schema.graphql', snapshot: true });
      expect((await tactiql(root, 'codegen')).status).toBe(0);
      const text = readFileSync(join(root, SNAPSHOT), 'utf8');
      writeFileSync(join(root, SNAPSHOT), `# stale snapshot\n${text}`);
      const fixed = await tactiql(root, 'check', '--fix', '--json');
      expect([fixed.status, fixed.json.ok, fixed.json.diagnostics]).toEqual([0, true, []]);
      expect(fixed.json.fixed).toEqual([
        {
          code: 'TACTIQL1340',
          file: SNAPSHOT,
          line: 1,
          column: 1,
          description: `Write ${SNAPSHOT} again`,
          changed: [SNAPSHOT],
        },
      ]);
      expect(readFileSync(join(root, SNAPSHOT), 'utf8')).toBe(text);

      writeFileSync(join(root, SNAPSHOT), `# stale snapshot\n${text}`);
      const printed = await tactiql(root, 'check', '--fix');
      expect(printed.status).toBe(0);
      expect(printed.stderr).toContain(
        `Fixed TACTIQL1340 at ${SNAPSHOT}:1:1: Write ${SNAPSHOT} again (changed ${SNAPSHOT})\nApplied 1 fix(es)\n`,
      );
      expect(readFileSync(join(root, SNAPSHOT), 'utf8')).toBe(text);

      rmSync(join(root, SNAPSHOT));
      const missing = await tactiql(root, 'check', '--fix', '--json');
      expect([missing.status, missing.json.fixed]).toEqual([1, []]);
      expect(missing.json.diagnostics).toEqual([
        expect.objectContaining({
          code: 'TACTIQL1341',
          message: expect.stringContaining('Run "pnpm exec tactiql codegen" and commit it.'),
        }),
      ]);
      expect(missing.json.diagnostics[0].fix).toBeUndefined();
    },
    compileLimit(4),
  );
});

describe('a rename the snapshot does not have yet', () => {
  it(
    'codegen --check, check and diff name the operations, <Later> parts and persisted ids that changed with a module that took a directory, and the file that caused it',
    async () => {
      const root = await project('renames', { schema: 'schema.graphql', snapshot: true });
      // Story's query renders Live (src/later/Live.tsx), whose <Later> holds Comments; Feed spreads Item's fragment (src/parts/Item.tsx).
      const files: Record<string, string> = {
        'src/Story.tsx': `import { startQuery } from './graphql';
import { Live } from './later/Live';

export function Story({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return todo ? <Live todo={todo} /> : null;
}
`,
        'src/later/Live.tsx': `import { Later, type Todo } from '../graphql';

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 2 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

export function Live({ todo }: { todo: Todo }) {
  return <article><h1>{todo.text}</h1><Later pending="…"><Comments todo={todo} /></Later></article>;
}
`,
        'src/parts/Item.tsx': `import type { Todo } from '../graphql';

export function Item({ todo }: { todo: Todo }) {
  return <b>{todo.done ? 'done' : 'open'}</b>;
}
`,
        'src/Feed.tsx': `import { startQuery } from './graphql';
import { Item } from './parts/Item';

export function Feed() {
  return <ul>{startQuery().todos({ limit: 5 }).map((todo) => <Item key={todo.id} todo={todo} />)}</ul>;
}
`,
      };
      for (const [file, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, file)), { recursive: true });
        writeFileSync(join(root, file), text);
      }
      expect((await tactiql(root, 'codegen')).status).toBe(0);
      git(root, 'add', '-A');
      git(root, 'commit', '-q', '-m', 'snapshot');
      // A module of each file name comes, as deep: src/later/Live.tsx and src/parts/Item.tsx take their directories.
      for (const file of ['src/live/Live.tsx', 'src/admin/Item.tsx']) {
        mkdirSync(dirname(join(root, file)), { recursive: true });
        writeFileSync(join(root, file), 'export function Other() {\n  return null;\n}\n');
      }
      const ci = await tactiql(root, 'codegen', '--check');
      const check = await tactiql(root, 'check', '--json');
      const diff = await tactiql(root, 'diff');
      const ids =
        /FeedQuery keeps its name, its persisted id (\w{12}) is now (\w{12})\. .*StoryQuery keeps its name, its persisted id (\w{12}) is now (\w{12})\./.exec(
          ci.stdout,
        )!;
      const note =
        "Renamed, because a module's name takes the directories that tell it apart from another module of its file name, and gives them back when that one goes. " +
        `src/parts/Item.tsx, since src/admin/Item.tsx has the same file name: FeedQuery keeps its name, its persisted id ${ids[1]} is now ${ids[2]}. ` +
        'src/later/Live.tsx, since src/live/Live.tsx has the same file name: <Later> Live_Comments is now later_Live_Comments, its retry Live_Comments_retry now later_Live_Comments_retry; ' +
        `StoryQuery keeps its name, its persisted id ${ids[3]} is now ${ids[4]}. ` +
        'The persisted ids changed with the names: a server that allows only known ids needs the new manifest.';
      // codegen --check: the note under the file it would write; check: in TACTIQL1340's message.
      expect(ci.status).toBe(1);
      expect(ci.stdout).toContain(`Out of date: ${SNAPSHOT}\n${note}\n`);
      expect(check.status).toBe(1);
      expect(check.json.diagnostics).toEqual([
        expect.objectContaining({
          code: 'TACTIQL1340',
          message: expect.stringContaining(`("pnpm exec tactiql diff" says what changed). ${note}`),
        }),
      ]);
      // diff: each query with what changed in its document and the file that caused it.
      expect(diff.stdout).toMatch(/^tactiql diff against main \(merge base \w{9}\): 2 operations renamed\.\n/);
      expect(diff.stdout).toContain(
        'FeedQuery   src/Feed.tsx:5\n' +
          '  renamed: kept its name; the module of src/parts/Item.tsx, whose fragment it spreads, took a directory, since src/admin/Item.tsx has the same file name\n' +
          `  persisted id  ${ids[1]} → ${ids[2]} (the names are in the document)\n\n` +
          'StoryQuery   src/Story.tsx:5\n' +
          '  renamed: <Later> Live_Comments is now later_Live_Comments, its retry Live_Comments_retry now later_Live_Comments_retry; ' +
          'the module of src/later/Live.tsx took a directory, since src/live/Live.tsx has the same file name\n' +
          `  persisted id  ${ids[3]} → ${ids[4]} (the names are in the document)\n`,
      );
    },
    compileLimit(4),
  );
});

describe('tactiql diff', () => {
  it(
    "says what the working tree's change costs against the base's snapshot, in three formats",
    async () => {
      const root = await project('diff', { schema: 'schema.graphql', snapshot: true });
      // The base has no snapshot yet: says so, and how to get one.
      const none = await tactiql(root, 'diff');
      expect(none.status).toBe(0);
      expect(none.stdout).toMatch(
        /^The base, main \(merge base \w{9}\), has no tactiql\.operations\.graphql: there is nothing to compare with\. Run "pnpm exec tactiql codegen --snapshot", commit tactiql\.operations\.graphql/,
      );
      expect((await tactiql(root, 'diff', '--json')).json).toMatchObject({
        ok: true,
        base: { ref: 'main', snapshot: null },
        operations: [],
      });

      await tactiql(root, 'codegen');
      git(root, 'add', '-A');
      git(root, 'commit', '-q', '-m', 'snapshot');
      git(root, 'checkout', '-q', '-b', 'feature');
      expect((await tactiql(root, 'diff')).stdout).toMatch(
        /^tactiql diff against main \(merge base \w{9}\): no operation changes\.\n$/,
      );

      // The details panel reads the todo's comments: fetched for every todo of the list.
      writeFileSync(
        join(root, 'src', 'Details.tsx'),
        DETAILS.replace(
          '{todo.text}',
          '{todo.text}{todo.comments({ first: 5 }).map((comment) => <i key={comment.id}>{comment.body}</i>)}',
        ),
      );
      const text = await tactiql(root, 'diff');
      expect(text.status).toBe(0);
      const head = text.stdout.split('\n')[0]!;
      expect(head).toMatch(/^tactiql diff against main \(merge base \w{9}\): 1 operation changed\.$/);
      expect(text.stdout.slice(head.length)).toMatch(
        new RegExp(
          '^\n\nListQuery   src/List\\.tsx:9\n' +
            '  \\+ comments\\(first: 5\\) \\{ body id \\}   up to 5 · per item of todos\\(limit: 50\\) · at most 250\n' +
            '      read at src/Details\\.tsx:5 · from src/List\\.tsx:13 `todos\\.find\\(\\(todo\\) => todo\\.id === selected\\)`\n' +
            `      why every item: ${LIST_ITEM_COST.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\n` +
            '  persisted id  \\w{12} → \\w{12}\n$',
        ),
      );
      const markdown = (await tactiql(root, 'diff', '--markdown')).stdout;
      expect(markdown).toContain(
        '<summary><code>ListQuery</code>: + comments(first: 5) { body id }   up to 5 · per item of todos(limit: 50) · at most 250</summary>',
      );
      const json = (await tactiql(root, 'diff', '--json')).json;
      expect(json).toMatchObject({
        version: 1,
        ok: true,
        base: { ref: 'main', mergeBase: true },
        counts: { 'list-field': 1, 'new-operation': 0 },
      });
      expect(json.operations[0].changes[0]).toMatchObject({
        kind: 'list-field',
        limit: 'up to 5',
        perItemOf: ['todos(limit: 50)'],
        atMost: 250,
        everyItem: LIST_ITEM_COST,
      });

      // --fail-on: exit code 1 when a change of those kinds is there; an unknown kind is a usage error.
      expect((await tactiql(root, 'diff', '--fail-on', 'new-operation')).status).toBe(0);
      const failing = await tactiql(root, 'diff', '--fail-on', 'new-operation,list-field');
      expect(failing.status).toBe(1);
      expect(failing.stderr).toContain('1 change(s) of a kind --fail-on names (new-operation, list-field).');
      expect((await tactiql(root, 'diff', '--fail-on', 'expensive')).status).toBe(2);
      // --base: another ref; one git does not know is a usage error.
      expect((await tactiql(root, 'diff', '--base', 'HEAD')).stdout).toMatch(
        /^tactiql diff against HEAD \(merge base \w{9}\): 1 operation changed\./,
      );
      expect((await tactiql(root, 'diff', '--base', 'nope')).status).toBe(2);
    },
    compileLimit(6),
  );

  it(
    'with files: only what an edit of them costs, the operations they start or their fragments are part of',
    async () => {
      const root = await project('diff-files', { schema: 'schema.graphql', snapshot: true });
      await tactiql(root, 'codegen');
      git(root, 'add', '-A');
      git(root, 'commit', '-q', '-m', 'snapshot');
      git(root, 'checkout', '-q', '-b', 'feature');
      // Two edits: the details panel reads the todo's comments (its fragment is part of ListQuery); Add logs the new todo's text.
      writeFileSync(
        join(root, 'src', 'Details.tsx'),
        DETAILS.replace(
          '{todo.text}',
          '{todo.text}{todo.comments({ first: 5 }).map((comment) => <i key={comment.id}>{comment.body}</i>)}',
        ),
      );
      writeFileSync(join(root, 'src', 'Add.tsx'), FILES['src/Add.tsx']!.replace(')).id)', ')).text)'));
      const names = async (args: string[]) =>
        (await tactiql(root, 'diff', ...args, '--json')).json.operations.map(
          (operation: { name: string }) => operation.name,
        );
      expect(await names([])).toEqual(expect.arrayContaining(['ListQuery', expect.stringMatching(/Mutation$/)]));
      expect((await names([])).length).toBe(2);

      const details = await tactiql(root, 'diff', 'src/Details.tsx');
      expect(details.status).toBe(0);
      expect(details.stdout).toMatch(
        /^tactiql diff against main \(merge base \w{9}\) for src\/Details\.tsx: 1 operation changed\.\n\nListQuery   src\/List\.tsx:9\n  \+ comments\(first: 5\)/,
      );
      expect(await names(['src/Details.tsx'])).toEqual(['ListQuery']);
      expect(await names(['src/Add.tsx'])).toEqual([expect.stringMatching(/Mutation$/)]);
      expect((await names(['src/Add.tsx', 'src/Details.tsx'])).length).toBe(2);
      expect((await tactiql(root, 'diff', 'src/Add.tsx', '--json')).json).toMatchObject({
        files: ['src/Add.tsx'],
        counts: { 'list-field': 0 },
      });
      expect((await tactiql(root, 'diff', 'src/Add.tsx', '--markdown')).stdout).toMatch(
        /^\*\*tactiql diff against main \(merge base \w{9}\) for src\/Add\.tsx\*\*: 1 operation changed\./,
      );
      // --fail-on counts only the changes of those files' operations.
      expect((await tactiql(root, 'diff', 'src/Add.tsx', '--fail-on', 'list-field')).status).toBe(0);
      expect((await tactiql(root, 'diff', 'src/Details.tsx', '--fail-on', 'list-field')).status).toBe(1);
      // A file the edit does not concern: nothing changes; a file that is no module: a usage problem.
      writeFileSync(join(root, 'src', 'Quiet.tsx'), 'export const quiet = 1;\n');
      expect((await tactiql(root, 'diff', 'src/Quiet.tsx')).stdout).toMatch(
        /^tactiql diff against main \(merge base \w{9}\) for src\/Quiet\.tsx: no operation changes\.\n$/,
      );
      expect((await tactiql(root, 'diff', 'src/Nope.tsx')).status).toBe(2);
    },
    compileLimit(8),
  );
});

describe('a snapshot committed before arguments were kept on one line', () => {
  // graphql-js's printer wrapped an object past 80 columns over several lines, in the field's line and in each note naming it.
  const FILTER = '{ done: false, authorIds: ["an-author-with-a-rather-long-id", "another-author"] }';
  const WRAPPED = '{\n  done: false\n  authorIds: ["an-author-with-a-rather-long-id", "another-author"]\n}';

  it(
    'diff says no change, check says once that it is stale, and codegen writes it on one line',
    async () => {
      const root = await project('wrapped', { schema: 'schema.graphql', snapshot: true });
      writeFileSync(
        join(root, 'src', 'List.tsx'),
        FILES['src/List.tsx']!.replace(
          'todos({ limit: 50 })',
          "todos({ limit: 50, filter: { done: false, authorIds: ['an-author-with-a-rather-long-id', 'another-author'] } })",
        ),
      );
      expect((await tactiql(root, 'codegen')).status).toBe(0);
      const text = readFileSync(join(root, SNAPSHOT), 'utf8');
      expect(text).toContain(`  todos(filter: ${FILTER}, limit: 50) {  # list · up to 50\n`);
      expect(text).toContain(`    text  # per item of todos(filter: ${FILTER}, limit: 50)\n`);
      writeFileSync(join(root, SNAPSHOT), text.replaceAll(FILTER, WRAPPED));
      git(root, 'add', '-A');
      git(root, 'commit', '-q', '-m', 'wrapped');
      git(root, 'checkout', '-q', '-b', 'feature');

      const diff = await tactiql(root, 'diff');
      expect(diff.status).toBe(0);
      expect(diff.stdout).toMatch(/^tactiql diff against main \(merge base \w{9}\): no operation changes\.\n$/);
      const check = await tactiql(root, 'check', '--json');
      expect(check.status).toBe(1);
      expect(check.json.diagnostics).toEqual([expect.objectContaining({ code: 'TACTIQL1340', file: SNAPSHOT })]);
      expect(check.json.diagnostics[0].message).toContain('Run "pnpm exec tactiql codegen" and commit it');
      expect((await tactiql(root, 'codegen')).stdout).toContain(`Wrote ${SNAPSHOT}\n`);
      expect(readFileSync(join(root, SNAPSHOT), 'utf8')).toBe(text);
      expect((await tactiql(root, 'check')).status).toBe(0);
    },
    compileLimit(5),
  );
});

describe('tactiql init', () => {
  it('says how to start the snapshot, and the check after it passes until then', async () => {
    const root = join(scratch, 'init');
    mkdirSync(root);
    writeFileSync(join(root, 'schema.graphql'), 'type Query { hello: String }');
    writeFileSync(
      join(root, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', jsx: 'react-jsx' },
        include: ['src'],
      }),
    );
    linkRuntime(root);
    const init = await tactiql(root, 'init');
    expect(init.status).toBe(0);
    // Not asked for in the config: a check passes before the first "tactiql codegen --snapshot".
    expect(readFileSync(join(root, 'tactiql.config.ts'), 'utf8')).not.toContain('snapshot');
    expect(init.stdout).toContain(
      `- Snapshot: none yet; "pnpm exec tactiql codegen --snapshot" writes ${SNAPSHOT} (every request the app sends, field by field)`,
    );
    // The next steps name the command in the package manager's form that never downloads (this scratch project sits under the repository's pnpm lockfile).
    expect(init.stdout).toContain(
      `  - Once a screen reads data: "pnpm exec tactiql codegen --snapshot", and commit ${SNAPSHOT} with each change`,
    );
    expect((await tactiql(root, 'check')).stderr).toContain(
      'Note: no operations snapshot: "pnpm exec tactiql codegen --snapshot" writes',
    );
    // Once it is there, init says it is kept.
    expect((await tactiql(root, 'codegen', '--snapshot')).status).toBe(0);
    expect((await tactiql(root, 'init')).stdout).toContain(
      `- Snapshot: ${SNAPSHOT}, every request the app sends, field by field, with where each field is read`,
    );
  });
});
