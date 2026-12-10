/**
 * The operations snapshot and `nogql diff`: each kind of change as a pair of projects (the
 * base, and the base with one edit), on both backends, in the three formats; the snapshot
 * file is the same whatever order the modules come in and after a rebuild, and one read
 * added is one line added (with the line under it that says where it is read).
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CHANGE_KINDS,
  Compiler,
  diffJson,
  diffSnapshots,
  formatDiff,
  formatDiffMarkdown,
  LIST_ITEM_COST,
  parseSnapshot,
  renderSnapshot,
  resolveConfig,
  snapshotOf,
  type BackendName,
  type ChangeKind,
  type DiffBase,
} from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures', 'app');
/** Inside the package, so that the generated module resolves `@nogql/runtime` and reads are typed. */
const scratch = join(here, '.scratch');
const outputs = join(here, '__snapshots__', 'diff');
const BASE: DiffBase = { ref: 'origin/main', commit: '0123456789abcdef', mergeBase: true };

/** The project every case edits: a list with a details panel given one item of it, a sidebar, a page, a mutation. */
const APP: Record<string, string> = {
  'List.tsx': `import { startQuery, type Todo } from './graphql';
import { Details } from './Details';

export function Row({ todo }: { todo: Todo }) {
  return <li>{todo.text}</li>;
}

export function List({ selected }: { selected: string }) {
  const query = startQuery();
  const todos = query.todos({ limit: 50 });
  return (
    <ul>
      {todos.map((todo) => <Row key={todo.id} todo={todo} />)}
      <Details todo={todos.find((todo) => todo.id === selected)} />
    </ul>
  );
}
`,
  'Details.tsx': `import type { Todo } from './graphql';

export function Details({ todo }: { todo: Todo | undefined }) {
  if (!todo) return null;
  return <p>{todo.text}</p>;
}
`,
  'Sidebar.tsx': `import { startQuery } from './graphql';

export function Sidebar({ showName }: { showName: boolean }) {
  const viewer = startQuery().viewer;
  return <aside>{showName && viewer?.name}</aside>;
}
`,
  'Page.tsx': `import { startQuery } from './graphql';

export function Page({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return <h1>{todo?.text}</h1>;
}
`,
  'Add.tsx': `import { startMutation } from './graphql';

export function Add() {
  const mutation = startMutation();
  return <button onClick={async () => console.log((await mutation.addTodo({ text: 'x' })).id)}>Add</button>;
}
`,
};

/** A case: the edit (files replaced, added or removed) and the kinds of change its diff has. */
interface Case {
  name: string;
  edit: Record<string, string | null>;
  kinds: ChangeKind[];
}

const replace = (file: string, from: string, to: string): Record<string, string> => {
  if (!APP[file]!.includes(from)) throw new Error(`${file} has no ${from}`);
  return { [file]: APP[file]!.replace(from, to) };
};

const COMMENTS = `import { startQuery } from './graphql';

export function Comments({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return <ul>{todo?.comments({ first: 10 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}
`;

const CASES: Case[] = [
  { name: 'new-operation', edit: { 'Comments.tsx': COMMENTS }, kinds: ['new-operation'] },
  {
    // The README's "List costs": a details panel given todos.find(...) reads comments.
    name: 'list-field-find',
    edit: replace('Details.tsx', '<p>{todo.text}</p>', '<p>{todo.text}{todo.comments({ first: 5 }).map((comment) => <i key={comment.id}>{comment.body}</i>)}</p>'),
    kinds: ['list-field'],
  },
  {
    // A row reads done: every item, as the list shows; and addTodo's response selects it for the list (mutationResults: 'shared').
    name: 'list-field-shared',
    edit: replace('List.tsx', '<li>{todo.text}</li>', "<li>{todo.text}{todo.done ? ' ✓' : ''}</li>"),
    kinds: ['list-field', 'shared'],
  },
  { name: 'field', edit: replace('Sidebar.tsx', '{showName && viewer?.name}', '{showName && viewer?.name}{viewer?.avatar({ size: 24 })}'), kinds: ['field'] },
  { name: 'unconditional', edit: replace('Sidebar.tsx', '{showName && viewer?.name}', '{showName}{viewer?.name}'), kinds: ['unconditional'] },
  { name: 'arguments', edit: replace('List.tsx', 'limit: 50', 'limit: 20'), kinds: ['arguments'] },
  {
    // The page reads the todo's comments: addTodo's result does not have them, so the page is asked again after it.
    name: 'refetch',
    edit: replace('Page.tsx', '<h1>{todo?.text}</h1>', '<h1>{todo?.text} ({todo?.comments({ first: 2 }).length})</h1>'),
    kinds: ['list-field', 'refetch'],
  },
  { name: 'removed-field', edit: replace('Sidebar.tsx', '{showName && viewer?.name}', ''), kinds: ['removed-field'] },
  { name: 'removed-operation', edit: { 'Page.tsx': null }, kinds: ['removed-operation'] },
];

/** The reverse of a case: the edited project is the base. */
const REVERSED: Case[] = [
  { name: 'conditional', edit: replace('Sidebar.tsx', '{showName && viewer?.name}', '{showName}{viewer?.name}'), kinds: ['conditional'] },
  {
    name: 'patched',
    edit: replace('Page.tsx', '<h1>{todo?.text}</h1>', '<h1>{todo?.text} ({todo?.comments({ first: 2 }).length})</h1>'),
    kinds: ['removed-field', 'patched'],
  },
];

describe.each<BackendName>(['typescript', 'tsrs'])('operations snapshot and diff on %s', (backend) => {
  let root: string;
  let compiler: Compiler;
  let present = new Set<string>();

  /** Writes the project as the base with these files replaced (null: removed), and tells the compiler. */
  const project = (edit: Record<string, string | null>) => {
    const files = { ...APP, ...edit };
    const created: string[] = [];
    const changed: string[] = [];
    const deleted: string[] = [];
    const next = new Set<string>();
    for (const [name, text] of Object.entries(files)) {
      const path = join(root, 'src', name);
      if (text === null) continue;
      next.add(path);
      if (!present.has(path)) created.push(path);
      else if (readFileSync(path, 'utf8') !== text) changed.push(path);
      else continue;
      writeFileSync(path, text);
    }
    for (const path of present) {
      if (next.has(path)) continue;
      rmSync(path);
      deleted.push(path);
    }
    present = next;
    compiler.update({ created, changed, deleted });
    const result = compiler.check();
    expect(result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([]);
    return snapshotOf(compiler, result.operations);
  };

  beforeAll(async () => {
    mkdirSync(scratch, { recursive: true });
    root = realpathSync(mkdtempSync(join(scratch, 'snapshot-')));
    copyFileSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
    copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
    mkdirSync(join(root, 'src'));
    for (const name of ['graphql.ts', 'jsx.d.ts', 'modules.d.ts']) copyFileSync(join(fixture, 'src', name), join(root, 'src', name));
    for (const [name, text] of Object.entries(APP)) writeFileSync(join(root, 'src', name), text);
    present = new Set(Object.keys(APP).map((name) => join(root, 'src', name)));
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
  }, 300_000);
  afterAll(() => {
    compiler?.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it('the base project: its snapshot file', async () => {
    const text = renderSnapshot(project({}));
    await expect(text).toMatchFileSnapshot(join(outputs, 'base.graphql'));
    // Read back as written.
    expect(renderSnapshot(parseSnapshot(text))).toBe(text);
  });

  const run = async (each: Case, reversed: boolean) => {
    const before = project(reversed ? each.edit : {});
    const after = project(reversed ? {} : each.edit);
    // What the diff reads: the base's file, as git show gives it.
    const diff = diffSnapshots(parseSnapshot(renderSnapshot(before)), parseSnapshot(renderSnapshot(after)));
    expect(diff).toEqual(diffSnapshots(before, after));
    const kinds = [...new Set(diff.operations.flatMap((operation) => operation.changes.map((change) => change.kind)))];
    expect(kinds.sort()).toEqual([...each.kinds].sort());
    // Most expensive first.
    const ranks = diff.operations.map((operation) => Math.min(...operation.changes.map((change) => CHANGE_KINDS.indexOf(change.kind))));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    await expect(formatDiff(diff, BASE)).toMatchFileSnapshot(join(outputs, `${each.name}.txt`));
    await expect(formatDiffMarkdown(diff, BASE)).toMatchFileSnapshot(join(outputs, `${each.name}.md`));
    await expect(`${JSON.stringify(diffJson(diff, BASE), null, 2)}\n`).toMatchFileSnapshot(join(outputs, `${each.name}.json`));
    return diff;
  };

  it.each(CASES)('$name', async (each) => {
    const diff = await run(each, false);
    // A changed document is a changed persisted id, said once per operation; what the cache does after a mutation is not in it.
    const documentChanged = diff.operations.filter((each) => each.status === 'changed' && each.changes.some((change) => change.kind !== 'refetch' && change.kind !== 'patched'));
    for (const operation of documentChanged) expect(operation.id).toBeDefined();
  });
  it.each(REVERSED)('$name', async (each) => {
    await run(each, true);
  });

  it("a field fetched for every item because one was picked out of the list says so, with the README's way out", async () => {
    project({});
    const before = project({});
    const after = project(CASES[1]!.edit);
    await expect(renderSnapshot(after)).toMatchFileSnapshot(join(outputs, 'list-field-find.graphql'));
    // The README shows this change as the snapshot's diff: its lines are the two files'.
    const readme = readFileSync(join(here, '..', '..', '..', 'README.md'), 'utf8');
    const block = /```diff\n([\s\S]*?)```/.exec(readme.slice(readme.indexOf('## What a change costs')))![1]!.trimEnd().split('\n');
    const base = renderSnapshot(before).split('\n');
    const head = renderSnapshot(after).split('\n');
    // Each side, read without the other's lines, is a run of lines of its file.
    const side = (file: string[], drop: string) => {
      const lines = block.filter((line) => !line.startsWith(drop)).map((line) => line.slice(1));
      const at = file.indexOf(lines[0]!);
      expect(file.slice(at, at + lines.length)).toEqual(lines);
    };
    side(base, '+');
    side(head, '-');
    const [list] = diffSnapshots(before, after).operations;
    expect(list!.changes[0]).toMatchObject({
      kind: 'list-field',
      field: 'comments(first: 5) { body id }',
      perItemOf: ['todos(limit: 50)'],
      everyItem: LIST_ITEM_COST,
    });
    expect(list!.changes[0]!.provenance).toMatch(/^read at src\/Details\.tsx:5 · from src\/List\.tsx:14 `todos\.find\(\(todo\) => todo\.id === selected\)`$/);
    // A row of the list reads its item: every item is shown, nothing to say.
    const rows = diffSnapshots(before, project(CASES[2]!.edit)).operations.find((operation) => operation.kind === 'query')!;
    expect(rows.changes[0]!.everyItem).toBeUndefined();
    // The README's bullet says the same, in the same words.
    expect(readme.replace(/\s+/g, ' ')).toContain(LIST_ITEM_COST);
  });

  it("nogql agents costs shows the diff of the README's list cost and of a mutation's response as they are printed", () => {
    const topic = readFileSync(join(here, '..', '..', 'cli', 'topics', 'costs.md'), 'utf8');
    expect(topic).toContain(readFileSync(join(outputs, 'list-field-find.txt'), 'utf8'));
    const shared = readFileSync(join(outputs, 'list-field-shared.txt'), 'utf8');
    expect(topic).toContain(shared.slice(shared.indexOf('Add_addTodoMutation')));
  });

  it('one read added is one line added, and the line under it that says where it is read', () => {
    const before = renderSnapshot(project({})).split('\n');
    const after = renderSnapshot(project(CASES[3]!.edit)).split('\n');
    // As git counts them: lines taken away and lines added, each line as often as it is there.
    const minus = (a: string[], b: string[]) => {
      const left = [...b];
      return a.filter((line) => {
        const at = left.indexOf(line);
        if (at < 0) return true;
        left.splice(at, 1);
        return false;
      });
    };
    const removed = minus(before, after);
    const added = minus(after, before);
    // The operation's header holds its persisted id.
    expect(removed).toEqual([expect.stringMatching(/^# SidebarQuery · query · src\/Sidebar\.tsx:4 · id \w{12}$/)]);
    expect(added).toEqual([
      expect.stringMatching(/^# SidebarQuery · query · src\/Sidebar\.tsx:4 · id \w{12}$/),
      '    avatar(size: 24)',
      '    #@ read at src/Sidebar.tsx:5',
    ]);
  });

  it('is the same whatever order the operations come in, and after a rebuild', async () => {
    const result = compiler.check();
    const text = renderSnapshot(snapshotOf(compiler, result.operations));
    expect(renderSnapshot(snapshotOf(compiler, [...result.operations].reverse()))).toBe(text);
    const again = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
    try {
      expect(renderSnapshot(snapshotOf(again, again.check().operations))).toBe(text);
    } finally {
      again.close();
    }
  }, 300_000);

  it('leaves out the operations only tests start, as the manifest does', () => {
    const snapshot = project({ 'List.test.tsx': "import { startQuery } from './graphql';\nexport function Probe() {\n  return startQuery().todos({ limit: 3 }).map((todo) => todo.done);\n}\n" });
    expect(compiler.check().operations.some((operation) => operation.test)).toBe(true);
    expect(snapshot.operations.map((operation) => operation.at).filter((at) => at.includes('.test.'))).toEqual([]);
  });

  it('writes nothing it cannot read back: every output file was made', () => {
    for (const each of [...CASES, ...REVERSED]) for (const format of ['txt', 'md', 'json']) expect(existsSync(join(outputs, `${each.name}.${format}`))).toBe(true);
  });
});
