/**
 * The operations snapshot from the command line: `codegen` writes it (`--snapshot` the first
 * time), `check` of the whole project fails on a stale one (TACTIQL1340) and on one the config
 * asks for that is missing (TACTIQL1341), and notes once that a project without one can have
 * it; `diff` reads the base's with git show and says what the working tree's change costs;
 * `init` turns it on for a new project and says so. Each runs the CLI in a process of its
 * own, in a git repository of its own.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { LIST_ITEM_COST } from '@tactiql/compiler';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'tactiql.js');
const fixture = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'app');
/** Inside the repository, so that the generated module resolves `@tactiql/runtime`. */
const scratchRoot = join(here, '.scratch');
mkdirSync(scratchRoot, { recursive: true });
const scratch = realpathSync(mkdtempSync(join(scratchRoot, 'diff-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function tactiql(cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, json: args.includes('--json') ? JSON.parse(result.stdout) : undefined };
}

function git(cwd: string, ...args: string[]) {
  const result = spawnSync('git', ['-c', 'user.name=tactiql', '-c', 'user.email=tactiql@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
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
function project(name: string, config: object = { schema: 'schema.graphql' }): string {
  const root = join(scratch, name);
  mkdirSync(join(root, 'src'), { recursive: true });
  copyFileSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
  copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
  for (const file of ['jsx.d.ts', 'modules.d.ts']) copyFileSync(join(fixture, 'src', file), join(root, 'src', file));
  for (const [file, text] of Object.entries(FILES)) writeFileSync(join(root, file), text);
  // The schema module first, then the config the test is about.
  writeFileSync(join(root, 'tactiql.config.json'), JSON.stringify({ schema: 'schema.graphql', snapshot: false }));
  expect(tactiql(root, 'codegen').status).toBe(0);
  writeFileSync(join(root, 'tactiql.config.json'), JSON.stringify(config));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  return root;
}

const SNAPSHOT = 'tactiql.operations.graphql';

describe('the snapshot in codegen and check', () => {
  it('an upgrading project: check passes and says the one command; codegen --snapshot writes it, codegen keeps it, check fails when it is stale', () => {
    const root = project('upgrade');
    const before = tactiql(root, 'check');
    expect(before.status).toBe(0);
    const note = `Note: no operations snapshot: "tactiql codegen --snapshot" writes ${SNAPSHOT}`;
    expect(before.stderr).toContain(note);
    expect(tactiql(root, 'check', '--json').json.notes).toEqual([expect.stringContaining('"tactiql codegen --snapshot" writes')]);
    // Only a check of the whole project: a module checked alone says nothing about it.
    expect(tactiql(root, 'check', 'src/List.tsx').stderr).not.toContain('Note:');
    // codegen without --snapshot writes none.
    expect(tactiql(root, 'codegen').stdout).not.toContain(SNAPSHOT);

    const first = tactiql(root, 'codegen', '--snapshot');
    expect(first.stdout).toContain(`Wrote ${SNAPSHOT}\n`);
    const text = readFileSync(join(root, SNAPSHOT), 'utf8');
    // Places, not lines: the module and the function around the code.
    expect(text).toContain('# ListQuery · query · src/List.tsx › List · id ');
    // Read in a row and in the panel given one todo: from the row, which is why every todo has it.
    expect(text).toContain('    #@ read at src/Details.tsx › Details, src/List.tsx › Row · from src/List.tsx › List `todo`\n    text  # per item of todos(limit: 50)\n');
    // Kept from now on: the file is there.
    expect(tactiql(root, 'codegen').stdout).toContain(`Up to date: ${SNAPSHOT}\n`);
    expect(tactiql(root, 'check').stderr).not.toContain('Note:');
    expect(tactiql(root, 'codegen', '--check').status).toBe(0);

    // A read added without codegen: check fails, naming the command; codegen --check too, writing nothing.
    writeFileSync(join(root, 'src', 'Details.tsx'), DETAILS.replace('{todo.text}', '{todo.text}{todo.done}'));
    const stale = tactiql(root, 'check', '--json');
    expect(stale.status).toBe(1);
    expect(stale.json.diagnostics).toEqual([expect.objectContaining({ code: 'TACTIQL1340', file: SNAPSHOT, topic: 'costs', recipe: expect.objectContaining({ id: 'run-codegen' }) })]);
    expect(stale.json.diagnostics[0].message).toContain('Run "tactiql codegen" and commit it');
    expect(tactiql(root, 'check', 'src/Details.tsx').status).toBe(0);
    const ci = tactiql(root, 'codegen', '--check', '--json');
    expect(ci.status).toBe(1);
    expect(ci.json.stale).toEqual([SNAPSHOT]);
    expect(readFileSync(join(root, SNAPSHOT), 'utf8')).toBe(text);
    // codegen: one line added for the read, and the one above it that says where.
    expect(tactiql(root, 'codegen').stdout).toContain(`Wrote ${SNAPSHOT}\n`);
    const added = readFileSync(join(root, SNAPSHOT), 'utf8').split('\n').filter((line) => !text.split('\n').includes(line));
    // addTodo's response carries nothing for it: the list it inserts into holds the new todo, and
    // a list is asked again for an insert, not given the fields of other queries.
    expect(added).toEqual([
      expect.stringMatching(/^# ListQuery · query · src\/List\.tsx › List · id \w{12}$/),
      '    #@ read at src/Details.tsx › Details · from src/List.tsx › List `todos.find((todo) => todo.id === selected)`',
      '    done  # per item of todos(limit: 50)',
    ]);
    expect(tactiql(root, 'check').status).toBe(0);

    // A merge conflict in it: codegen writes it again without reading it.
    writeFileSync(join(root, SNAPSHOT), `<<<<<<< HEAD\n${text}=======\n${text}>>>>>>> other\n`);
    expect(tactiql(root, 'check').status).toBe(1);
    expect(tactiql(root, 'codegen').status).toBe(0);
    expect(tactiql(root, 'check').status).toBe(0);
  }, compileLimit(6));

  it('a config that asks for it: missing is TACTIQL1341 at the config; snapshot: false is neither kept nor noted', () => {
    const root = project('asked', { schema: 'schema.graphql', snapshot: true });
    const missing = tactiql(root, 'check', '--json');
    expect(missing.status).toBe(1);
    expect(missing.json.diagnostics).toEqual([expect.objectContaining({ code: 'TACTIQL1341', file: 'tactiql.config.json', topic: 'costs' })]);
    expect(tactiql(root, 'codegen').stdout).toContain(`Wrote ${SNAPSHOT}\n`);
    expect(tactiql(root, 'check').status).toBe(0);

    const off = project('off', { schema: 'schema.graphql', snapshot: false });
    const checked = tactiql(off, 'check');
    expect(checked.status).toBe(0);
    expect(checked.stderr).not.toContain('Note:');
    expect(tactiql(off, 'codegen', '--snapshot').status).toBe(2);
  }, compileLimit(2));

  it('a project with errors: codegen leaves the snapshot as it is and says why; check reports the errors, not the snapshot', () => {
    const root = project('errors', { schema: 'schema.graphql', snapshot: 'ops/operations.graphql' });
    expect(tactiql(root, 'codegen').stdout).toContain('Wrote ops/operations.graphql\n');
    // Schema data handed to code out of sight that takes a todo: TACTIQL1007.
    writeFileSync(join(root, 'src', 'Details.tsx'), `declare function show(todo: Todo): string;\n${DETAILS.replace('{todo.text}', '{show(todo)}')}`);
    const codegen = tactiql(root, 'codegen');
    expect(codegen.status).toBe(0);
    expect(codegen.stderr).toContain('Not written: ops/operations.graphql: the project has errors');
    const check = tactiql(root, 'check', '--json');
    expect(check.json.diagnostics.map((diagnostic: { code: string }) => diagnostic.code)).not.toContain('TACTIQL1340');
  }, compileLimit(2));
});

describe('tactiql diff', () => {
  it("says what the working tree's change costs against the base's snapshot, in three formats", () => {
    const root = project('diff', { schema: 'schema.graphql', snapshot: true });
    // The base has no snapshot yet: says so, and how to get one.
    const none = tactiql(root, 'diff');
    expect(none.status).toBe(0);
    expect(none.stdout).toMatch(/^The base, main \(merge base \w{9}\), has no tactiql\.operations\.graphql: there is nothing to compare with\. Run "tactiql codegen --snapshot", commit tactiql\.operations\.graphql/);
    expect(tactiql(root, 'diff', '--json').json).toMatchObject({ ok: true, base: { ref: 'main', snapshot: null }, operations: [] });

    tactiql(root, 'codegen');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'snapshot');
    git(root, 'checkout', '-q', '-b', 'feature');
    expect(tactiql(root, 'diff').stdout).toMatch(/^tactiql diff against main \(merge base \w{9}\): no operation changes\.\n$/);

    // The details panel reads the todo's comments: fetched for every todo of the list.
    writeFileSync(join(root, 'src', 'Details.tsx'), DETAILS.replace('{todo.text}', '{todo.text}{todo.comments({ first: 5 }).map((comment) => <i key={comment.id}>{comment.body}</i>)}'));
    const text = tactiql(root, 'diff');
    expect(text.status).toBe(0);
    const head = text.stdout.split('\n')[0]!;
    expect(head).toMatch(/^tactiql diff against main \(merge base \w{9}\): 1 operation changed\.$/);
    expect(text.stdout.slice(head.length)).toMatch(new RegExp(
      '^\n\nListQuery   src/List\\.tsx:9\n' +
      '  \\+ comments\\(first: 5\\) \\{ body id \\}   per item of todos\\(limit: 50\\)\n' +
      '      read at src/Details\\.tsx:5 · from src/List\\.tsx:13 `todos\\.find\\(\\(todo\\) => todo\\.id === selected\\)`\n' +
      `      why every item: ${LIST_ITEM_COST.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\n` +
      '  persisted id  \\w{12} → \\w{12}\n$',
    ));
    const markdown = tactiql(root, 'diff', '--markdown').stdout;
    expect(markdown).toContain('<summary><code>ListQuery</code>: + comments(first: 5) { body id }   per item of todos(limit: 50)</summary>');
    const json = tactiql(root, 'diff', '--json').json;
    expect(json).toMatchObject({ version: 1, ok: true, base: { ref: 'main', mergeBase: true }, counts: { 'list-field': 1, 'new-operation': 0 } });
    expect(json.operations[0].changes[0]).toMatchObject({ kind: 'list-field', perItemOf: ['todos(limit: 50)'], everyItem: LIST_ITEM_COST });

    // --fail-on: exit code 1 when a change of those kinds is there; an unknown kind is a usage error.
    expect(tactiql(root, 'diff', '--fail-on', 'new-operation').status).toBe(0);
    const failing = tactiql(root, 'diff', '--fail-on', 'new-operation,list-field');
    expect(failing.status).toBe(1);
    expect(failing.stderr).toContain('1 change(s) of a kind --fail-on names (new-operation, list-field).');
    expect(tactiql(root, 'diff', '--fail-on', 'expensive').status).toBe(2);
    // --base: another ref; one git does not know is a usage error.
    expect(tactiql(root, 'diff', '--base', 'HEAD').stdout).toMatch(/^tactiql diff against HEAD \(merge base \w{9}\): 1 operation changed\./);
    expect(tactiql(root, 'diff', '--base', 'nope').status).toBe(2);
  }, compileLimit(6));
});

describe('tactiql init', () => {
  it('says how to start the snapshot, and the check after it passes until then', () => {
    const root = join(scratch, 'init');
    mkdirSync(root);
    writeFileSync(join(root, 'schema.graphql'), 'type Query { hello: String }');
    writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', jsx: 'react-jsx' }, include: ['src'] }));
    const init = tactiql(root, 'init');
    expect(init.status).toBe(0);
    // Not asked for in the config: a check passes before the first "tactiql codegen --snapshot".
    expect(readFileSync(join(root, 'tactiql.config.ts'), 'utf8')).not.toContain('snapshot');
    expect(init.stdout).toContain(`- Snapshot: none yet; "tactiql codegen --snapshot" writes ${SNAPSHOT} (every request the app sends, field by field)`);
    // The next steps name the command in the package manager's form that never downloads (this scratch project sits under the repository's pnpm lockfile).
    expect(init.stdout).toContain(`  - Once a screen reads data: "pnpm exec tactiql codegen --snapshot", and commit ${SNAPSHOT} with each change`);
    expect(tactiql(root, 'check').stderr).toContain('Note: no operations snapshot: "tactiql codegen --snapshot" writes');
    // Once it is there, init says it is kept.
    expect(tactiql(root, 'codegen', '--snapshot').status).toBe(0);
    expect(tactiql(root, 'init').stdout).toContain(`- Snapshot: ${SNAPSHOT}, every request the app sends, field by field, with where each field is read`);
  });
});
