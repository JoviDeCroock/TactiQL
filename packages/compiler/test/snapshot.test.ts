/**
 * The operations snapshot and `tactiql diff`: each kind of change as a pair of projects (the
 * base, and the base with one edit), on both backends, in the three formats; the snapshot
 * file is the same whatever order the modules come in and after a rebuild, one read added is
 * one line added (with the line above it that says where it is read), and the file names
 * places, not lines: lines added above a read change no byte of it.
 */
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse, print, valueFromASTUntyped, type FieldNode, type OperationDefinitionNode } from 'graphql';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  BuildSession,
  CHANGE_KINDS,
  Compiler,
  diffJson,
  diffSnapshots,
  formatDiff,
  formatDiffMarkdown,
  LIST_ITEM_COST,
  loadConfig,
  parseSnapshot,
  renameNote,
  renderSnapshot,
  resolveConfig,
  writeSchemaModule,
  snapshotOf,
  snapshotState,
  why,
  type BackendName,
  type ChangeKind,
  type DiffBase,
  type Snapshot,
  type SnapshotDiff,
} from '../src/index.ts';
import { printInline } from '../src/shared/print.ts';
import { SnapshotTracker } from '../src/reports/snapshot/tracker.ts';
import { runtimeStub } from './projectRuntime.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures', 'app');
/** Inside the package, so that the generated module resolves `@tactiql/runtime` and reads are typed. */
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

/** A subscription to new todos (for the dev server's snapshot: its section says where queries read what it selects). */
const LATEST = `import { startSubscription } from './graphql';

export function Latest() {
  const todo = startSubscription().todoAdded();
  return <p>{todo?.id}</p>;
}
`;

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

const SEARCH = `import { startQuery } from './graphql';

export function Found() {
  const results = startQuery().search({ text: 'a' });
  return <ul>{results.map((result) => <li key={result.__typename}>{result.__typename === 'Todo' ? result.text : result.name}</li>)}</ul>;
}
`;

const CASES: Case[] = [
  { name: 'new-operation', edit: { 'Comments.tsx': COMMENTS }, kinds: ['new-operation'] },
  {
    // The guide's "List costs": a details panel given todos.find(...) reads comments.
    name: 'list-field-find',
    edit: replace(
      'Details.tsx',
      '<p>{todo.text}</p>',
      '<p>{todo.text}{todo.comments({ first: 5 }).map((comment) => <i key={comment.id}>{comment.body}</i>)}</p>',
    ),
    kinds: ['list-field'],
  },
  {
    // A row reads done: every item, as the list shows. addTodo's response does not select it: the
    // list is asked again after it whatever its result carries (a list of Todo).
    name: 'list-field-row',
    edit: replace('List.tsx', '<li>{todo.text}</li>', "<li>{todo.text}{todo.done ? ' ✓' : ''}</li>"),
    kinds: ['list-field'],
  },
  {
    name: 'field',
    edit: replace(
      'Sidebar.tsx',
      '{showName && viewer?.name}',
      '{showName && viewer?.name}{viewer?.avatar({ size: 24 })}',
    ),
    kinds: ['field'],
  },
  {
    name: 'unconditional',
    edit: replace('Sidebar.tsx', '{showName && viewer?.name}', '{showName}{viewer?.name}'),
    kinds: ['unconditional'],
  },
  { name: 'arguments', edit: replace('List.tsx', 'limit: 50', 'limit: 20'), kinds: ['arguments'] },
  {
    // The page reads the todo's comments: addTodo's result does not have them, so the page is asked again after it.
    // And addTodo's response no longer selects the text the page read: it would spare nothing.
    name: 'refetch',
    edit: replace('Page.tsx', '<h1>{todo?.text}</h1>', '<h1>{todo?.text} ({todo?.comments({ first: 2 }).length})</h1>'),
    kinds: ['list-field', 'refetch', 'removed-field'],
  },
  { name: 'removed-field', edit: replace('Sidebar.tsx', '{showName && viewer?.name}', ''), kinds: ['removed-field'] },
  // addTodo's response selected the page's text for it: no page, no field.
  { name: 'removed-operation', edit: { 'Page.tsx': null }, kinds: ['removed-operation', 'removed-field'] },
  {
    // The call writes the viewer's name beside the result: the sidebar, which reads it, is asked again after it.
    name: 'patch',
    edit: replace(
      'Add.tsx',
      "mutation.addTodo({ text: 'x' })",
      "mutation.addTodo({ text: 'x' }, { patch: { __typename: 'User', id: 'u1', name: 'x' } })",
    ),
    kinds: ['patch'],
  },
  // refetch: false: the list the cache would ask is left alone (QA9 F: such a call asks nothing).
  {
    name: 'left-alone',
    edit: replace('Add.tsx', "mutation.addTodo({ text: 'x' })", "mutation.addTodo({ text: 'x' }, { refetch: false })"),
    kinds: ['left-alone'],
  },
  {
    // refetch names User: the sidebar is asked, the list left alone.
    name: 'refetch-types',
    edit: replace(
      'Add.tsx',
      "mutation.addTodo({ text: 'x' })",
      "mutation.addTodo({ text: 'x' }, { refetch: ['User'] })",
    ),
    kinds: ['refetch', 'left-alone'],
  },
  {
    // The page reads done of the todo it holds by its id: addTodo's response selects it, which
    // leaves the page alone after it (mutationResults: 'shared').
    name: 'shared',
    edit: replace('Page.tsx', '<h1>{todo?.text}</h1>', "<h1>{todo?.text}{todo?.done ? ' ✓' : ''}</h1>"),
    kinds: ['field', 'shared'],
  },
  // A new request with a list no argument limits: the line says `unbounded`.
  { name: 'new-operation-unbounded', edit: { 'Search.tsx': SEARCH }, kinds: ['new-operation'] },
  // The limit argument goes: `up to 50 → unbounded`.
  { name: 'arguments-unbounded', edit: replace('List.tsx', 'limit: 50', 'offset: 10'), kinds: ['arguments'] },
];

/** The reverse of a case: the edited project is the base. */
const REVERSED: Case[] = [
  {
    name: 'conditional',
    edit: replace('Sidebar.tsx', '{showName && viewer?.name}', '{showName}{viewer?.name}'),
    kinds: ['conditional'],
  },
  {
    name: 'patched',
    edit: replace('Page.tsx', '<h1>{todo?.text}</h1>', '<h1>{todo?.text} ({todo?.comments({ first: 2 }).length})</h1>'),
    kinds: ['removed-field', 'patched', 'shared'],
  },
  {
    name: 'unpatch',
    edit: replace(
      'Add.tsx',
      "mutation.addTodo({ text: 'x' })",
      "mutation.addTodo({ text: 'x' }, { patch: { __typename: 'User', id: 'u1', name: 'x' } })",
    ),
    kinds: ['unpatch'],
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
      mkdirSync(dirname(path), { recursive: true });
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
    for (const name of ['jsx.d.ts', 'modules.d.ts', 'react.d.ts'])
      copyFileSync(join(fixture, 'src', name), join(root, 'src', name));
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    for (const [name, text] of Object.entries(APP)) writeFileSync(join(root, 'src', name), text);
    present = new Set(Object.keys(APP).map((name) => join(root, 'src', name)));
    // The fixture's own src/graphql.ts is generated and not committed: write the project's.
    const config = resolveConfig({ root, schema: 'schema.graphql', mutationResults: 'shared', backend });
    writeSchemaModule(config);
    compiler = await Compiler.create(config);
  }, compileLimit(1));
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
    // As tactiql diff reads them: the base's file as git show gives it, the working tree compiled (with its lines).
    const diff = diffSnapshots(parseSnapshot(renderSnapshot(before)), after);
    // The same changes as between the two files; only where they are told differs (lines, not places).
    const placeless = (each: typeof diff) =>
      each.operations.map(({ at, ...operation }) => ({
        ...operation,
        changes: operation.changes.map(({ provenance, because, ...change }) => change),
      }));
    expect(placeless(diff)).toEqual(
      placeless(diffSnapshots(parseSnapshot(renderSnapshot(before)), parseSnapshot(renderSnapshot(after)))),
    );
    expect(placeless(diff)).toEqual(placeless(diffSnapshots(before, after)));
    const kinds = [...new Set(diff.operations.flatMap((operation) => operation.changes.map((change) => change.kind)))];
    expect(kinds.sort()).toEqual([...each.kinds].sort());
    // Most expensive first.
    const ranks = diff.operations.map((operation) =>
      Math.min(...operation.changes.map((change) => CHANGE_KINDS.indexOf(change.kind))),
    );
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    await expect(formatDiff(diff, BASE)).toMatchFileSnapshot(join(outputs, `${each.name}.txt`));
    await expect(formatDiffMarkdown(diff, BASE)).toMatchFileSnapshot(join(outputs, `${each.name}.md`));
    await expect(`${JSON.stringify(diffJson(diff, BASE), null, 2)}\n`).toMatchFileSnapshot(
      join(outputs, `${each.name}.json`),
    );
    return diff;
  };

  it.each(CASES)('$name', async (each) => {
    const diff = await run(each, false);
    // A changed document is a changed persisted id, said once per operation; what the cache does after a mutation is not in it.
    const documentChanged = diff.operations.filter(
      (each) =>
        each.status === 'changed' &&
        each.changes.some((change) => !['refetch', 'patched', 'patch', 'unpatch', 'left-alone'].includes(change.kind)),
    );
    for (const operation of documentChanged) expect(operation.id).toBeDefined();
  });
  it.each(REVERSED)('$name', async (each) => {
    await run(each, true);
  });

  it('counts a call with refetch: false as asking nothing, and one with refetch types as asking those (QA9 F)', () => {
    const lines = (edit: Record<string, string>) =>
      project(edit).operations.find((operation) => operation.name === 'Add_addTodoMutation')!.after;
    expect(lines(CASES.find((each) => each.name === 'left-alone')!.edit as Record<string, string>)).toEqual([
      'ListQuery: not asked again: refetch: false',
      'PageQuery: not asked again: refetch: false',
    ]);
    expect(lines(CASES.find((each) => each.name === 'refetch-types')!.edit as Record<string, string>)).toEqual([
      "ListQuery: not asked again: it holds none of the types refetch: ['User'] names",
      "PageQuery: not asked again: it holds none of the types refetch: ['User'] names",
      "SidebarQuery: asked again: refetch: ['User'] names User",
    ]);
  });

  it("a field fetched for every item because one was picked out of the list says so, with the guide's way out", async () => {
    project({});
    const before = project({});
    const after = project(CASES[1]!.edit);
    await expect(renderSnapshot(after)).toMatchFileSnapshot(join(outputs, 'list-field-find.graphql'));
    // The guide (docs/guide/costs.md) shows this change as the snapshot's diff: its lines are the two files'.
    const readme = readFileSync(join(here, '..', '..', '..', 'docs', 'guide', 'costs.md'), 'utf8');
    const block = /```diff\n([\s\S]*?)```/
      .exec(readme.slice(readme.indexOf('## What a change costs')))![1]!
      .trimEnd()
      .split('\n');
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
    // In the diff, lines of the working tree; in the file, places.
    expect(list!.changes[0]!.provenance).toBe(
      'read at src/Details.tsx:5 · from src/List.tsx:14 `todos.find((todo) => todo.id === selected)`',
    );
    const [placed] = diffSnapshots(before, parseSnapshot(renderSnapshot(after))).operations;
    expect(placed!.changes[0]).toMatchObject({
      provenance:
        'read at src/Details.tsx › Details · from src/List.tsx › List `todos.find((todo) => todo.id === selected)`',
      everyItem: LIST_ITEM_COST,
    });
    // A row of the list reads its item: every item is shown, nothing to say.
    const rows = diffSnapshots(before, project(CASES[2]!.edit)).operations.find(
      (operation) => operation.kind === 'query',
    )!;
    expect(rows.changes[0]!.everyItem).toBeUndefined();
    // The guide's bullet (docs/guide/queries.md, "Costs to know") says the same, in the same words.
    const queries = readFileSync(join(here, '..', '..', '..', 'docs', 'guide', 'queries.md'), 'utf8');
    expect(queries.replace(/\s+/g, ' ')).toContain(LIST_ITEM_COST);
  });

  it("tactiql agents costs shows the diff of the guide's list cost and of a mutation's response as they are printed", () => {
    const topic = readFileSync(join(here, '..', '..', 'cli', 'topics', 'costs.md'), 'utf8');
    expect(topic).toContain(readFileSync(join(outputs, 'list-field-find.txt'), 'utf8'));
    const shared = readFileSync(join(outputs, 'shared.txt'), 'utf8');
    expect(topic).toContain(shared.slice(shared.indexOf('Add_addTodoMutation')));
  });

  /** As git counts them: the lines of `a` not in `b`, each line as often as it is there. */
  const minus = (a: string[], b: string[]) => {
    const left = [...b];
    return a.filter((line) => {
      const at = left.indexOf(line);
      if (at < 0) return true;
      left.splice(at, 1);
      return false;
    });
  };

  it('says a field read through state its component sets is read through that state, in the snapshot and in why', () => {
    // (useState: the global the fixture's react.d.ts declares.)
    const selected = `import { startQuery, type Todo } from './graphql';
export function Selected() {
  const todos = startQuery().todos({ limit: 3 });
  const [selected, setSelected] = useState<Todo | null>(null);
  return <div>{todos.map((todo) => <button key={todo.id} onClick={() => setSelected(todo)} />)}<p>{selected?.text}</p></div>;
}
`;
    const lines = renderSnapshot(project({ 'Selected.tsx': selected })).split('\n');
    const text = lines.findIndex(
      (line, index) =>
        index > lines.findIndex((each) => each.startsWith('# SelectedQuery')) && line.startsWith('    text '),
    );
    expect(lines[text - 1]).toBe('    #@ read at src/Selected.tsx › Selected › selected (state)');
    const answer = why(compiler, join(root, 'src', 'Selected.tsx'), 5, 110)!;
    expect(answer.read?.text).toBe('selected?.text');
    expect(answer.landings).toEqual([
      expect.objectContaining({ field: 'text', state: { name: 'selected', line: 4, column: 10 } }),
    ]);
    project({});
  });

  it('one read added is one line added, and the line above it that says where it is read', () => {
    const before = renderSnapshot(project({})).split('\n');
    const after = renderSnapshot(project(CASES[3]!.edit)).split('\n');
    // The operation's header holds its persisted id.
    expect(minus(before, after)).toEqual([
      expect.stringMatching(/^# SidebarQuery · query · src\/Sidebar\.tsx › Sidebar · id \w{12}$/),
    ]);
    expect(minus(after, before).sort()).toEqual([
      '    #@ read at src/Sidebar.tsx › Sidebar',
      '    avatar(size: 24)',
      expect.stringMatching(/^# SidebarQuery · query · src\/Sidebar\.tsx › Sidebar · id \w{12}$/),
    ]);
    // The `#@` line is the field's under it.
    const at = after.indexOf('    avatar(size: 24)');
    expect(after[at - 1]).toBe('    #@ read at src/Sidebar.tsx › Sidebar');
  });

  it('names places, not lines: blank lines and an import added at the top of a module change no byte', () => {
    const before = renderSnapshot(project({}));
    const shifted = Object.fromEntries(
      Object.entries(APP).map(([name, text]) => [name, `import type {} from './graphql';\n\n\n\n${text}`]),
    );
    expect(renderSnapshot(project(shifted))).toBe(before);
    // The diff, from the working tree, shows the lines where they are now.
    const diff = diffSnapshots(
      parseSnapshot(before),
      project({
        ...shifted,
        ...Object.fromEntries(
          Object.entries(CASES[3]!.edit).map(([name, text]) => [
            name,
            `import type {} from './graphql';\n\n\n\n${text}`,
          ]),
        ),
      }),
    );
    expect(diff.operations[0]).toMatchObject({
      at: 'src/Sidebar.tsx:8',
      changes: [{ kind: 'field', provenance: 'read at src/Sidebar.tsx:9' }],
    });
  });

  it('a read moved to another component changes exactly the lines that name where it is read, and the persisted id', () => {
    const before = renderSnapshot(project({})).split('\n');
    // Details no longer reads the text; a new Title component, given the same todo, does.
    const after = renderSnapshot(
      project({
        'Details.tsx': `import type { Todo } from './graphql';

function Title({ todo }: { todo: Todo }) {
  return <b>{todo.text}</b>;
}

export function Details({ todo }: { todo: Todo | undefined }) {
  if (!todo) return null;
  return <p><Title todo={todo} /></p>;
}
`,
      }),
    ).split('\n');
    const lines = (place: string) => [
      // The mutation's response selects the text for the reads of other queries: this one among them.
      `    #@ for other queries (Todo.text): ${place}, src/List.tsx › Row, src/Page.tsx › Page`,
      // The document has Title's fragment now: another persisted id.
      expect.stringMatching(/^# ListQuery · query · src\/List\.tsx › List · id \w{12}$/),
      `    #@ read at ${place}, src/List.tsx › Row · from src/List.tsx › List \`todo\``,
    ];
    expect(minus(before, after)).toEqual(lines('src/Details.tsx › Details'));
    expect(minus(after, before)).toEqual(lines('src/Details.tsx › Title'));
  });

  it('a module whose name takes a directory, because a module of its file name came, is renamed in the diff, with the file that came', () => {
    const page = APP['Page.tsx']!.replace("'./graphql'", "'../graphql'");
    const before = project({ 'Page.tsx': null, 'pages/Page.tsx': page });
    // Nothing else is named Page: the module is.
    expect(before.operations.map((operation) => operation.name)).toContain('PageQuery');
    // admin/Page.tsx comes, as deep: each takes its directory, and the base's PageQuery is pages_PageQuery.
    const after = project({ 'Page.tsx': null, 'pages/Page.tsx': page, 'admin/Page.tsx': page });
    const diff = diffSnapshots(before, after, (file) => (file === 'src/pages/Page.tsx' ? ['src/admin/Page.tsx'] : []));
    expect(diff.operations.map(({ name, status, renamed }) => ({ name, status, renamed }))).toEqual([
      { name: 'admin_PageQuery', status: 'added', renamed: undefined },
      { name: 'pages_PageQuery', status: 'renamed', renamed: { from: 'PageQuery', because: ['src/admin/Page.tsx'] } },
    ]);
    expect(formatDiff(diff, BASE)).toContain(
      "pages_PageQuery   src/pages/Page.tsx:4\n  renamed: was PageQuery; its module's name took a directory, since src/admin/Page.tsx has the same file name\n  persisted id",
    );
    expect(formatDiff(diff, BASE).split('\n')[0]).toMatch(/1 new request, 1 operation renamed\.$/);
    project({});
  });

  it('says which <Later> parts, retry operations and persisted ids changed with a module that took a directory, and which module and namesake caused it', () => {
    // A query in Story.tsx renders Live (later/Live.tsx), whose <Later> holds Comments; Feed spreads the fragment of Item (parts/Item.tsx).
    const parts = {
      'Story.tsx': `import { startQuery } from './graphql';
import { Live } from './later/Live';

export function Story({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return todo ? <Live todo={todo} /> : null;
}
`,
      'later/Live.tsx': `import { Later, type Todo } from '../graphql';

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 2 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

export function Live({ todo }: { todo: Todo }) {
  return <article><h1>{todo.text}</h1><Later pending="…"><Comments todo={todo} /></Later></article>;
}
`,
      'parts/Item.tsx': `import type { Todo } from '../graphql';

export function Item({ todo }: { todo: Todo }) {
  return <b>{todo.done ? 'done' : 'open'}</b>;
}
`,
      'Feed.tsx': `import { startQuery } from './graphql';
import { Item } from './parts/Item';

export function Feed() {
  return <ul>{startQuery().todos({ limit: 5 }).map((todo) => <Item key={todo.id} todo={todo} />)}</ul>;
}
`,
    };
    const before = project(parts);
    // live/Live.tsx and admin/Item.tsx come: later/Live.tsx and parts/Item.tsx take their directories.
    const after = project({
      ...parts,
      'live/Live.tsx': 'export function Live() {\n  return null;\n}\n',
      'admin/Item.tsx': 'export function Item() {\n  return null;\n}\n',
    });
    const namesakes = (file: string) =>
      ({ 'src/later/Live.tsx': ['src/live/Live.tsx'], 'src/parts/Item.tsx': ['src/admin/Item.tsx'] })[file] ?? [];
    const diff = diffSnapshots(before, after, namesakes);
    const ids = Object.fromEntries(diff.operations.map((operation) => [operation.name, operation.id!]));
    // Both kept their names; what changed is in their documents: a part's label and its retry, a spread fragment's name.
    expect(diff.operations.map(({ name, status, renamed, changes }) => ({ name, status, renamed, changes }))).toEqual([
      {
        name: 'FeedQuery',
        status: 'renamed',
        renamed: { from: 'FeedQuery', through: [{ file: 'src/parts/Item.tsx', because: ['src/admin/Item.tsx'] }] },
        changes: [],
      },
      {
        name: 'StoryQuery',
        status: 'renamed',
        renamed: {
          from: 'StoryQuery',
          parts: [
            {
              from: 'Live_Comments',
              to: 'later_Live_Comments',
              retry: { from: 'Live_Comments_retry', to: 'later_Live_Comments_retry' },
              file: 'src/later/Live.tsx',
              because: ['src/live/Live.tsx'],
            },
          ],
        },
        changes: [],
      },
    ]);
    expect(formatDiff(diff, BASE)).toBe(
      'tactiql diff against origin/main (merge base 012345678): 2 operations renamed.\n\n' +
        'FeedQuery   src/Feed.tsx:5\n' +
        '  renamed: kept its name; the module of src/parts/Item.tsx, whose fragment it spreads, took a directory, since src/admin/Item.tsx has the same file name\n' +
        `  persisted id  ${ids.FeedQuery!.before} → ${ids.FeedQuery!.after} (the names are in the document)\n\n` +
        'StoryQuery   src/Story.tsx:5\n' +
        '  renamed: <Later> Live_Comments is now later_Live_Comments, its retry Live_Comments_retry now later_Live_Comments_retry; ' +
        'the module of src/later/Live.tsx took a directory, since src/live/Live.tsx has the same file name\n' +
        `  persisted id  ${ids.StoryQuery!.before} → ${ids.StoryQuery!.after} (the names are in the document)\n`,
    );
    // What tactiql codegen --check, TACTIQL1340 and a build say: by module, with the file that caused it.
    expect(renameNote(diff)).toBe(
      "Renamed, because a module's name takes the directories that tell it apart from another module of its file name, and gives them back when that one goes. " +
        `src/parts/Item.tsx, since src/admin/Item.tsx has the same file name: FeedQuery keeps its name, its persisted id ${ids.FeedQuery!.before} is now ${ids.FeedQuery!.after}. ` +
        'src/later/Live.tsx, since src/live/Live.tsx has the same file name: <Later> Live_Comments is now later_Live_Comments, its retry Live_Comments_retry now later_Live_Comments_retry; ' +
        `StoryQuery keeps its name, its persisted id ${ids.StoryQuery!.before} is now ${ids.StoryQuery!.after}. ` +
        'The persisted ids changed with the names: a server that allows only known ids needs the new manifest.',
    );
    // Many at once: the first five, then how many more.
    const many: SnapshotDiff = {
      operations: Array.from({ length: 7 }, (_, index) => ({
        name: `pages_Page${index}Query`,
        kind: 'query',
        at: `src/pages/Page${index}.tsx:4`,
        status: 'renamed' as const,
        renamed: { from: `Page${index}Query` },
        id: { before: 'aaaaaaaaaaaa', after: 'bbbbbbbbbbbb' },
        changes: [],
      })),
    };
    expect(renameNote(many)).toMatch(
      /: Page4Query is now pages_Page4Query\. And 2 more; "tactiql diff" lists them\. The persisted ids changed/,
    );
    expect(renameNote(many)).not.toContain('Page5Query');
    project({});
  });

  it("a guard the query cannot keep is said where the field is: why every row pays, in the TACTIQL1342 note's words", async () => {
    const sidebar = (state: 'before' | 'after') => ({
      'Sidebar.tsx': `import { startQuery } from './graphql';

export function Sidebar() {
${state === 'before' ? '  const [open] = useState(false);\n' : ''}  const viewer = startQuery().viewer;
${state === 'after' ? '  const [open] = useState(false);\n' : ''}  return <aside>{open && viewer?.avatar({ size: 24 })}</aside>;
}
`,
    });
    const kept = project(sidebar('before'));
    const dropped = project(sidebar('after'));
    const field = (snapshot: Snapshot) =>
      snapshot.operations
        .find((each) => each.name === 'SidebarQuery')!
        .fields.find((each) => each.text.startsWith('avatar'))!;
    expect(field(kept)).toMatchObject({
      text: 'avatar(size: 24) @include(if: $open)',
      provenance: 'read at src/Sidebar.tsx › Sidebar',
    });
    // The file names the place the guard is decided, without its line; the diff, from the working tree, with it.
    expect(field(dropped)).toMatchObject({
      text: 'avatar(size: 24)',
      provenance:
        'read at src/Sidebar.tsx › Sidebar · fetched whatever "open" says (declared after startQuery()) in src/Sidebar.tsx › Sidebar',
      lines:
        'read at src/Sidebar.tsx:6 · fetched whatever "open" says (declared at line 5, after startQuery()) at src/Sidebar.tsx:6',
    });
    expect(renderSnapshot(dropped)).toContain(
      '    #@ read at src/Sidebar.tsx › Sidebar · fetched whatever "open" says (declared after startQuery()) in src/Sidebar.tsx › Sidebar\n    avatar(size: 24)\n',
    );
    // The note says the same guard, with the same reason.
    const notes = compiler.notes(compiler.check().operations).filter((diagnostic) => diagnostic.code === 'TACTIQL1342');
    expect(notes.map((note) => note.message)).toEqual([
      expect.stringContaining(
        '"open" is declared at line 5, after startQuery(), so the query cannot keep it as a condition',
      ),
    ]);
    const diff = diffSnapshots(parseSnapshot(renderSnapshot(kept)), dropped);
    expect(diff.operations[0]!.changes).toEqual([
      expect.objectContaining({
        kind: 'unconditional',
        field: 'avatar(size: 24)',
        before: '@include(if: $open)',
        after: 'always',
        provenance:
          'read at src/Sidebar.tsx:6 · fetched whatever "open" says (declared at line 5, after startQuery()) at src/Sidebar.tsx:6',
      }),
    ]);
    expect(formatDiff(diff, BASE)).toContain('fetched whatever "open" says (declared at line 5, after startQuery())');
  });

  it("a read in a lazy component is that component's place, as for one imported", () => {
    const imported = renderSnapshot(project({}));
    const loaded = renderSnapshot(
      project({
        'List.tsx': APP['List.tsx']!.replace(
          "import { Details } from './Details';",
          "import { lazy } from 'react';\n\nconst Details = lazy(() => import('./Details').then((module) => ({ default: module.Details })));",
        ),
      }),
    );
    // The same reads, the same places: only the list's module moved its lines.
    expect(loaded).toBe(imported);
    expect(loaded).toContain(
      '    #@ read at src/Details.tsx › Details, src/List.tsx › Row · from src/List.tsx › List `todo`\n    text  # per item of todos(limit: 50)\n',
    );
  });

  it('two reads in one function are one place; a named function inside a component is a place of its own', () => {
    const twice = renderSnapshot(
      project(replace('Page.tsx', '<h1>{todo?.text}</h1>', '<h1 title={todo?.text}>{todo?.text}</h1>')),
    );
    expect(twice).toBe(renderSnapshot(project({})));
    expect(twice).toContain('    #@ read at src/Page.tsx › Page\n    text\n');
    const inner = renderSnapshot(
      project(
        replace(
          'Page.tsx',
          '<h1>{todo?.text}</h1>',
          '<h1 onClick={function onShow() { alert(todo?.text); }}>{todo?.text}</h1>',
        ),
      ),
    );
    expect(inner).toContain('    #@ read at src/Page.tsx › Page, src/Page.tsx › Page › onShow\n    text\n');
  });

  it(
    'a dev server follows the modules it compiles again: after each edit, the same file as a check of the whole project, written a step at a time',
    async () => {
      // Its own copy of the project: a build session as the dev plugins run it, every module handed out.
      const dev = realpathSync(mkdtempSync(join(scratch, 'snapshot-dev-')));
      cpSync(root, dev, { recursive: true });
      for (const [name, text] of Object.entries(APP)) writeFileSync(join(dev, 'src', name), text);
      // A subscription no edit touches: its event lists where queries read the fields it selects for them (`for other queries`), which edits elsewhere move.
      writeFileSync(join(dev, 'src', 'Latest.tsx'), LATEST);
      for (const name of ['Comments.tsx', 'List.test.tsx']) rmSync(join(dev, 'src', name), { force: true });
      rmSync(join(dev, 'tactiql.operations.graphql'), { force: true });
      const session = new BuildSession({ config: { root: dev, schema: 'schema.graphql', backend, snapshot: true } });
      await session.start(dev, { serve: true, production: false });
      try {
        const file = join(dev, 'tactiql.operations.graphql');
        const whole = () => renderSnapshot(snapshotOf(session.compiler!, session.compiler!.check().operations));
        const handOut = (files: readonly string[]) => {
          for (const each of files) if (existsSync(each)) session.transform(each, readFileSync(each, 'utf8'));
        };
        handOut(session.compiler!.sourceFiles());
        /** A turn of the event loop: a write in steps runs one step a turn. */
        const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
        /** The write a dev server schedules, run to its end a step at a time (no delay). Whether it wrote. */
        const scheduled = () =>
          new Promise<boolean>((resolve) => expect(session.scheduleSnapshot(0, resolve)).toBe(true));
        expect(await scheduled()).toBe(true);
        expect(readFileSync(file, 'utf8')).toBe(whole());
        let files: Record<string, string> = { ...APP };
        /** Saves these files (null: deleted) as a dev server is told and compiles what it says changed. */
        const edit = (edit: Record<string, string | null>) => {
          const reported: { file: string; event: 'create' | 'update' | 'delete' }[] = [];
          for (const [name, text] of Object.entries(edit)) {
            const path = join(dev, 'src', name);
            if (text === null) {
              rmSync(path);
              reported.push({ file: path, event: 'delete' });
              const { [name]: _, ...rest } = files;
              files = rest;
            } else {
              reported.push({ file: path, event: name in files ? 'update' : 'create' });
              writeFileSync(path, text);
              files = { ...files, [name]: text };
            }
          }
          handOut([...reported.map((each) => each.file), ...session.changed(reported)]);
        };
        /** Saves these files, and writes the snapshot as a dev server does: the file then. */
        const save = async (changes: Record<string, string | null>) => {
          edit(changes);
          await scheduled();
          return readFileSync(file, 'utf8');
        };
        const back = (edit: Record<string, string | null>) =>
          Object.fromEntries(Object.keys(edit).map((name) => [name, APP[name] ?? null]));
        const moved = {
          'Details.tsx':
            "import type { Todo } from './graphql';\n\nfunction Title({ todo }: { todo: Todo }) {\n  return <b>{todo.text}</b>;\n}\n\nexport function Details({ todo }: { todo: Todo | undefined }) {\n  if (!todo) return null;\n  return <p><Title todo={todo} /></p>;\n}\n",
        };
        const inner = replace(
          'Page.tsx',
          '<h1>{todo?.text}</h1>',
          '<h1 onClick={function onShow() { alert(todo?.text); }}>{todo?.text}</h1>',
        );
        const renamed = replace(
          'Page.tsx',
          '<h1>{todo?.text}</h1>',
          '<h1 onClick={function onReveal() { alert(todo?.text); }}>{todo?.text}</h1>',
        );
        const spread = replace('List.tsx', 'todo.id === selected', 'selected === todo.id');
        const shifted = { 'List.tsx': `\n\n${APP['List.tsx']}` };
        // A module whose component has another's name: its operations are named after the module.
        const twice = { 'Sidebar2.tsx': APP['Sidebar.tsx']! };
        for (const edit of [
          ...[...CASES, ...REVERSED].map((each) => each.edit),
          moved,
          inner,
          renamed,
          spread,
          shifted,
          twice,
        ]) {
          expect(await save(edit)).toBe(whole());
          expect(await save(back(edit))).toBe(whole());
        }
        // The write after an edit of one module analyses no module the dev server did not compile for it: not every module
        // with a query (it did, to learn that none asks a query again by its key: `# asked once per ...`).
        const analysed = () =>
          new Set(
            [...(session.compiler as unknown as { analyses: Map<string, unknown> }).analyses]
              .filter(([, analysis]) => analysis)
              .map(([path]) => relative(join(dev, 'src'), path)),
          );
        const sidebar = replace('Sidebar.tsx', 'showName && viewer?.name', 'showName ? viewer?.name : null');
        const sidebarFile = join(dev, 'src', 'Sidebar.tsx');
        writeFileSync(sidebarFile, sidebar['Sidebar.tsx']!);
        files = { ...files, ...sidebar };
        handOut([sidebarFile, ...session.changed([{ file: sidebarFile, event: 'update' }])]);
        const held = analysed();
        session.writeSnapshot();
        expect(held.has('Sidebar.tsx')).toBe(true);
        expect([...analysed()].filter((path) => !held.has(path))).toEqual([]);
        expect(readFileSync(file, 'utf8')).toBe(whole());
        expect(await save(back(sidebar))).toBe(whole());
        // A row that asks its todo again by its key: the rows that render it say how often, also after an edit of
        // another module, which keeps the row's operations as they were.
        const keyed = replace(
          'List.tsx',
          'return <li>{todo.text}</li>;',
          "const more = startQuery(todo);\n  return <li>{todo.text}{more.done ? ' (done)' : ''}</li>;",
        );
        expect(await save(keyed)).toBe(whole());
        expect(readFileSync(file, 'utf8')).toContain('# asked once per item of todos that renders Row');
        expect(await save(sidebar)).toBe(whole());
        expect(await save(back(sidebar))).toBe(whole());
        expect(await save(back(keyed))).toBe(whole());
        expect(readFileSync(file, 'utf8')).not.toContain('# asked once per');
        // A module with an error: nothing written, and the next write checks the whole project.
        const before = readFileSync(file, 'utf8');
        const broken = replace('Sidebar.tsx', 'viewer?.name', '(viewer as any).name');
        expect(await save(broken)).toBe(before);
        expect(session.compiler!.check().diagnostics.some((diagnostic) => diagnostic.severity === 'error')).toBe(true);
        expect(await save(back(broken))).toBe(whole());
        // A callback whose component an edit of another module takes away: what it reads is in no query (TACTIQL1020), which
        // only a check of the whole project says. Nothing written then either.
        const pick =
          "import { startQuery, type Todo } from './graphql';\n\nexport function Pick({ onPick }: { onPick: (todo: Todo) => void }) {\n" +
          '  return startQuery().todos({ limit: 5 }).map((todo) => <button key={todo.id} onClick={() => onPick(todo)}>{todo.text}</button>);\n}\n';
        const picks = {
          'Pick.tsx': pick,
          'Panel.tsx':
            "import type { Todo } from './graphql';\nimport { Pick } from './Pick';\n\nexport function Panel(props: { onPick: (todo: Todo) => void }) {\n  return <Pick onPick={props.onPick} />;\n}\n",
          'Picks.tsx':
            "import { Panel } from './Panel';\n\nexport function Picks() {\n  return <Panel onPick={(todo) => alert(todo.author?.name)} />;\n}\n",
        };
        const picked = await save(picks);
        expect(picked).toBe(whole());
        expect(await save({ 'Pick.tsx': pick.replace('function Pick(', 'function PickOne(') })).toBe(picked);
        expect(session.compiler!.check().diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['TACTIQL1020']);
        expect(await save({ 'Pick.tsx': pick })).toBe(picked);
        expect(await save({ 'Pick.tsx': null, 'Panel.tsx': null, 'Picks.tsx': null })).toBe(whole());

        // While a write is under way: what holds it, what drops it, what ends it. The session's bookkeeping: one checker.
        if (backend === 'typescript') {
          const told: boolean[] = [];
          /** Schedules the write, and lets it run this many steps. */
          const begin = async (steps: number) => {
            expect(session.scheduleSnapshot(0, (wrote) => told.push(wrote))).toBe(true);
            const from = session.snapshotSlices;
            while (session.snapshotSlices < from + steps) {
              expect(session.snapshotPending).toBe(true);
              await turn();
            }
          };
          const text = () => readFileSync(file, 'utf8');
          const field = CASES.find((each) => each.name === 'field')!.edit;
          // A request in flight (`hold`, which the Vite plugin takes from a request's arrival to its answer): no step runs.
          const last = text();
          edit(field);
          await begin(3);
          const release = session.hold();
          const at = session.snapshotSlices;
          for (let index = 0; index < 50; index++) await turn();
          await new Promise((resolve) => setTimeout(resolve, 20));
          expect(session.snapshotSlices).toBe(at);
          expect(text()).toBe(last);
          release();
          while (session.snapshotPending) await turn();
          expect(told).toEqual([true]);
          expect(text()).toBe(whole());
          // An edit between two steps: the write begun before it writes nothing, and the one after it is written whole.
          const before = text();
          edit(back(field));
          await begin(3);
          const meant = whole();
          edit(keyed);
          const seen = new Set<string>();
          while (session.snapshotPending) {
            seen.add(text());
            await turn();
          }
          const after = text();
          expect(after).toBe(whole());
          expect(new Set([before, meant, after]).size).toBe(3);
          expect([...seen].filter((each) => each !== before)).toEqual([]);
          expect(told).toEqual([true, true]);
          // A process that ends (`flushSnapshot`): the steps left are run at once.
          edit(back(keyed));
          await begin(3);
          session.flushSnapshot();
          expect(session.snapshotPending).toBe(false);
          expect(told).toEqual([true, true, true]);
          expect(text()).toBe(whole());
          // A session closed mid-write: the file as it was, nothing told.
          const kept = text();
          edit(field);
          await begin(3);
          session.close();
          for (let index = 0; index < 20; index++) await turn();
          expect(session.snapshotPending).toBe(false);
          expect(text()).toBe(kept);
          expect(told).toEqual([true, true, true]);
        }
      } finally {
        session.close();
        rmSync(dev, { recursive: true, force: true });
      }
      // A dev session saving the snapshot after each edit: 4.3 s user + sys CPU alone on typescript, 3.3 on tsrs (Dec 21).
    },
    compileLimit(5),
  );

  it(
    'is the same whatever order the operations come in, and after a rebuild',
    async () => {
      const result = compiler.check();
      const text = renderSnapshot(snapshotOf(compiler, result.operations));
      expect(renderSnapshot(snapshotOf(compiler, [...result.operations].reverse()))).toBe(text);
      const again = await Compiler.create(
        resolveConfig({ root, schema: 'schema.graphql', mutationResults: 'shared', backend }),
      );
      try {
        expect(renderSnapshot(snapshotOf(again, again.check().operations))).toBe(text);
      } finally {
        again.close();
      }
    },
    compileLimit(1),
  );

  it('writes no description on a variable definition into a document (printInline leaves one out)', () => {
    const operations = compiler.check().operations;
    expect(operations.some((operation) => operation.document.includes('$'))).toBe(true);
    for (const operation of operations) {
      for (const definition of parse(operation.document).definitions) {
        if (definition.kind === 'OperationDefinition')
          expect(definition.variableDefinitions?.filter((each) => each.description) ?? []).toEqual([]);
      }
    }
  });

  it('leaves out the operations only tests start, as the manifest does', () => {
    const snapshot = project({
      'List.test.tsx':
        "import { startQuery } from './graphql';\nexport function Probe() {\n  return startQuery().todos({ limit: 3 }).map((todo) => todo.done);\n}\n",
    });
    expect(compiler.check().operations.some((operation) => operation.test)).toBe(true);
    expect(snapshot.operations.map((operation) => operation.at).filter((at) => at.includes('.test.'))).toEqual([]);
  });

  it('writes nothing it cannot read back: every output file was made', () => {
    for (const each of [...CASES, ...REVERSED])
      for (const format of ['txt', 'md', 'json'])
        expect(existsSync(join(outputs, `${each.name}.${format}`))).toBe(true);
  });
});

describe("a mutation call's patch in the snapshot", () => {
  // The optimistic values' fixtures: patch beside any mutation (`tactiql print <mutation>` lists the same queries).
  const optimistic = join(here, 'fixtures', 'optimistic');
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(
      resolveConfig({ root: optimistic, schema: 'schema.graphql', mutationResults: 'shared', backend: 'typescript' }),
    );
  }, compileLimit(1));
  afterAll(() => compiler?.close());

  it('says which queries a patch makes asked again after the mutation, as the request log names it', () => {
    const snapshot = snapshotOf(compiler, compiler.check().operations);
    const after = (name: string) => snapshot.operations.find((operation) => operation.name === name)!.after;
    // Todo.done is not in the result: ChoicesQuery is asked again for its list whatever the result carries.
    expect(after('PatchOption_updateTodoMutation2')).toEqual(
      expect.arrayContaining([
        // A User is in the result only where its data has one (QA9 #10).
        'ChoicesQuery: asked again: list of Todo, when the result names another User than it holds: link to User from Query, Todo; patch writes Todo.done',
        'PatchOptionQuery: asked again: list of Todo; patch writes Query.openCount',
      ]),
    );
    // A field no query reads asks nothing again.
    expect(after('PatchOption_clearCompletedMutation').join('\n')).not.toContain('patch writes');
    expect(renderSnapshot(snapshot)).toContain(
      '# after this mutation: PatchOptionQuery: asked again: list of Todo; patch writes Query.openCount\n',
    );
  });
});

describe('arguments on one line', () => {
  // As a version that printed each argument with graphql-js wrote them: an object past 80 columns over several lines.
  const WRAPPED = `# CheckoutPage_setOrderShippingAddressMutation · mutation · src/pages/CheckoutPage.tsx › CheckoutPage · id d2057fd8b762
mutation CheckoutPage_setOrderShippingAddressMutation($fullName: String) {
  setOrderShippingAddress(input: {
  fullName: $fullName
  streetLine1: "1 Test Street"
  city: "Ghent"
  postalCode: "9000"
  countryCode: "BE"
}) {
    ... on NoActiveOrderError {
      #@ read at src/pages/CheckoutPage.tsx › CheckoutPage
      message
    }
  }
}
# after this mutation: OrderPageQuery: asked again: when it holds the order: reads Order.shippingAddress{}

# SearchPage_feedPagesQuery · query · src/pages/SearchPage.tsx › SearchPage · id ac63d3dea1ae
query SearchPage_feedPagesQuery($deferredTerm: String, $filter: SearchInput = {
  term: "a default long enough to wrap the variable's line"
  groupByProduct: true
}, $skip: Int) {
  #@ read at src/pages/SearchPage.tsx › SearchPage › feed
  search(input: {
  term: $deferredTerm
  note: """
  a block string
  with "quotes" and a ( bracket
  """
  groupByProduct: true
  take: 12
  skip: $skip
}) @include(if: $skip) {
    #@ read at src/pages/SearchPage.tsx › SearchPage
    facetValues {  # list
      #@ read at src/components/FacetFilters.tsx › FacetFilters · from src/pages/SearchPage.tsx › SearchPage \`first.facetValues({ a: (\`
      count  # per item of search(input: {
  term: $deferredTerm
  note: """
  a block string
  with "quotes" and a ( bracket
  """
  groupByProduct: true
  take: 12
  skip: $skip
}).facetValues
    }
  }
}
`;
  const INPUT =
    '{ term: $deferredTerm, note: "a block string\\nwith \\"quotes\\" and a ( bracket", groupByProduct: true, take: 12, skip: $skip }';
  const ONE_LINE = `# CheckoutPage_setOrderShippingAddressMutation · mutation · src/pages/CheckoutPage.tsx › CheckoutPage · id d2057fd8b762
mutation CheckoutPage_setOrderShippingAddressMutation($fullName: String) {
  setOrderShippingAddress(input: { fullName: $fullName, streetLine1: "1 Test Street", city: "Ghent", postalCode: "9000", countryCode: "BE" }) {
    ... on NoActiveOrderError {
      #@ read at src/pages/CheckoutPage.tsx › CheckoutPage
      message
    }
  }
}
# after this mutation: OrderPageQuery: asked again: when it holds the order: reads Order.shippingAddress{}

# SearchPage_feedPagesQuery · query · src/pages/SearchPage.tsx › SearchPage · id ac63d3dea1ae
query SearchPage_feedPagesQuery($deferredTerm: String, $filter: SearchInput = { term: "a default long enough to wrap the variable's line", groupByProduct: true }, $skip: Int) {
  #@ read at src/pages/SearchPage.tsx › SearchPage › feed
  search(input: ${INPUT}) @include(if: $skip) {
    #@ read at src/pages/SearchPage.tsx › SearchPage
    facetValues {  # list
      #@ read at src/components/FacetFilters.tsx › FacetFilters · from src/pages/SearchPage.tsx › SearchPage \`first.facetValues({ a: (\`
      count  # per item of search(input: ${INPUT}).facetValues
    }
  }
}
`;

  it('reads a snapshot whose arguments graphql-js wrapped as the same snapshot on one line: no change to diff', () => {
    const wrapped = parseSnapshot(WRAPPED);
    expect(wrapped).toEqual(parseSnapshot(ONE_LINE));
    expect(wrapped.operations.map((operation) => operation.fields.length)).toEqual([3, 3]);
    expect(diffSnapshots(wrapped, parseSnapshot(ONE_LINE)).operations).toEqual([]);
    // Written back on one line, each field and signature: no line of it opens a bracket it does not close.
    const written = renderSnapshot(wrapped);
    expect(written.endsWith(`\n${ONE_LINE}`)).toBe(true);
  });

  it('reads back what it writes, and a snapshot diffs empty against itself', () => {
    const snapshot = parseSnapshot(ONE_LINE);
    expect(parseSnapshot(renderSnapshot(snapshot))).toEqual(snapshot);
    expect(diffSnapshots(snapshot, snapshot).operations).toEqual([]);
  });

  it('a value changed inside a long argument: the field once, with its old and new arguments', () => {
    const diff = diffSnapshots(
      parseSnapshot(WRAPPED),
      parseSnapshot(ONE_LINE.replace('city: "Ghent"', 'city: "Antwerp"')),
    );
    expect(
      formatDiff(diff, BASE)
        .split('\n')
        .filter((line) => line.startsWith('  ')),
    ).toEqual([
      '  ~ setOrderShippingAddress(input: { fullName: $fullName, streetLine1: "1 Test Street", city: "Ghent", postalCode: "9000", countryCode: "BE" }) → ' +
        'setOrderShippingAddress(input: { fullName: $fullName, streetLine1: "1 Test Street", city: "Antwerp", postalCode: "9000", countryCode: "BE" })',
    ]);
  });

  it.each([
    ['an object', 'f(a: { b: 1, c: $x })'],
    ['an empty object and list', 'f(a: {}, b: [])'],
    [
      'a list of objects',
      `f(a: [${Array.from({ length: 6 }, (_, index) => `{ id: "item-${index}", deep: { list: [1, 2, 3] } }`).join(', ')}])`,
    ],
    ['a nested object', `f(a: { b: { c: { d: ${JSON.stringify('x'.repeat(90))} } } })`],
    ['a string with escapes', `f(a: ${JSON.stringify('a "quoted" \\ back\tslash\nand a line'.repeat(4))})`],
    ['a block string', 'f(a: """\n  two\n  lines\n""")'],
    [
      'a directive beside long arguments',
      `f(a: { b: ${JSON.stringify('y'.repeat(100))} }) @include(if: $x) @custom(v: { w: ${JSON.stringify('z'.repeat(90))} })`,
    ],
  ])('printInline puts %s on one line, as graphql-js prints what fits', (_name, source) => {
    const field = (parse(`{ ${source} }`).definitions[0] as OperationDefinitionNode).selectionSet
      .selections[0] as FieldNode;
    const inline = [...field.arguments!.map(printInline), ...(field.directives ?? []).map(printInline)];
    for (const text of inline) expect(text).not.toContain('\n');
    // Parsed again, the same values; what graphql-js prints on one line is printed the same.
    const again = (
      parse(`{ f(${field.arguments!.map(printInline).join(', ')}) }`).definitions[0] as OperationDefinitionNode
    ).selectionSet.selections[0] as FieldNode;
    expect(again.arguments!.map((argument) => valueFromASTUntyped(argument.value))).toEqual(
      field.arguments!.map((argument) => valueFromASTUntyped(argument.value)),
    );
    for (const [index, argument] of field.arguments!.entries()) {
      if (!print(argument).includes('\n')) expect(inline[index]).toBe(print(argument));
    }
  });

  it('a variable definition with a long default value on one line', () => {
    const operation = parse(
      `query Q($a: [TodoFilter!] = [${Array.from({ length: 5 }, () => '{ done: true, authorIds: ["someone-with-a-long-id"] }').join(', ')}] @deprecated) { f }`,
    ).definitions[0] as OperationDefinitionNode;
    const text = printInline(operation.variableDefinitions![0]!);
    expect(print(operation.variableDefinitions![0]!)).toContain('\n');
    expect(text).toBe(
      `$a: [TodoFilter!] = [${Array.from({ length: 5 }, () => '{ done: true, authorIds: ["someone-with-a-long-id"] }').join(', ')}] @deprecated`,
    );
  });

  // The committed snapshots of the examples: each reads back as the file it is, and diffs empty against itself.
  const examples = join(here, '..', '..', '..', 'examples');
  it.each(readdirSync(examples).filter((name) => existsSync(join(examples, name, 'tactiql.operations.graphql'))))(
    "the %s example's snapshot reads back as written",
    (name) => {
      const text = readFileSync(join(examples, name, 'tactiql.operations.graphql'), 'utf8');
      const snapshot = parseSnapshot(text);
      expect(snapshot.operations.length).toBeGreaterThan(0);
      expect(renderSnapshot(snapshot)).toBe(text);
      expect(parseSnapshot(renderSnapshot(snapshot))).toEqual(snapshot);
      expect(diffSnapshots(snapshot, snapshot).operations).toEqual([]);
    },
  );
});

describe('what a string argument holds', () => {
  // Every text a reader of the snapshot looks for, inside strings: in a field's argument, a directive's, a variable's default, a `per item of` label.
  const ODD = 'x  # y · z › w) @v {';
  const quoted = JSON.stringify(ODD);
  const TEXT = `# Q · query · src/Q.tsx › Q · id 0123456789ab
query Q($s: String = ${quoted}) {
  #@ read at src/Q.tsx › Q \`query.search({ text: (\`
  search(text: ${quoted}) @custom(v: ${quoted}) {  # list
    #@ read at src/Q.tsx › Q
    comments {  # list · per item of search(text: ${quoted})
      body  # per item of search(text: ${quoted}) › comments
    }
  }
  other: todo(id: ${quoted}) @include(if: $s)
}
`;
  /** The list's string changed, in its line and in the labels that name it. */
  const changed = (to: string) =>
    TEXT.replace(`search(text: ${quoted}) @custom`, `search(text: ${JSON.stringify(to)}) @custom`).replaceAll(
      `per item of search(text: ${quoted})`,
      `per item of search(text: ${JSON.stringify(to)})`,
    );

  it('reads each field, its notes and the signature whatever its strings hold, and a `#@` line cut mid-bracket before a field', () => {
    const [operation] = parseSnapshot(TEXT).operations;
    expect(operation!.signature).toBe(`query Q($s: String = ${quoted})`);
    expect(operation!.fields).toEqual([
      {
        text: `search(text: ${quoted}) @custom(v: ${quoted})`,
        depth: 1,
        open: true,
        notes: ['list'],
        provenance: 'read at src/Q.tsx › Q `query.search({ text: (`',
      },
      {
        text: 'comments',
        depth: 2,
        open: true,
        notes: ['list', `per item of search(text: ${quoted})`],
        provenance: 'read at src/Q.tsx › Q',
      },
      { text: 'body', depth: 3, open: false, notes: [`per item of search(text: ${quoted}) › comments`] },
      { text: `other: todo(id: ${quoted}) @include(if: $s)`, depth: 1, open: false, notes: [] },
    ]);
  });

  it('reads back what it writes, and diffs empty against itself', () => {
    const snapshot = parseSnapshot(TEXT);
    expect(renderSnapshot(snapshot).endsWith(`\n${TEXT}`)).toBe(true);
    expect(parseSnapshot(renderSnapshot(snapshot))).toEqual(snapshot);
    expect(diffSnapshots(snapshot, snapshot).operations).toEqual([]);
  });

  it('a string changed: the field once, its directives and lists read outside the string', () => {
    const after = parseSnapshot(changed(`${ODD}!`));
    const diff = diffSnapshots(parseSnapshot(TEXT), after);
    expect(
      formatDiff(diff, BASE)
        .split('\n')
        .filter((line) => line.startsWith('  ')),
    ).toEqual([`  ~ search(text: ${quoted}) → search(text: ${JSON.stringify(`${ODD}!`)})`]);
    // A field added under the list: per item of the list as written, its string whole.
    const added = parseSnapshot(
      TEXT.replace('      body  #', `      id  # per item of search(text: ${quoted}) › comments\n      body  #`),
    );
    const [change] = diffSnapshots(parseSnapshot(TEXT), added).operations[0]!.changes;
    expect(change).toMatchObject({ field: 'id', perItemOf: [`search(text: ${quoted})`, 'comments'] });
  });

  it('printInline writes such a string as GraphQL reads it back', () => {
    const field = (parse(`{ f(a: ${quoted}) @d(v: ${quoted}) }`).definitions[0] as OperationDefinitionNode).selectionSet
      .selections[0] as FieldNode;
    expect(printInline(field.arguments![0]!)).toBe(`a: ${quoted}`);
    expect(printInline(field.directives![0]!)).toBe(`@d(v: ${quoted})`);
  });

  it('a variable definition is written without a description', () => {
    const operation = parse('query Q("""what it is for""" $a: Int = 1) { f }')
      .definitions[0] as OperationDefinitionNode;
    expect(printInline(operation.variableDefinitions![0]!)).toBe('$a: Int = 1');
  });
});

// Each example commits its operations snapshot, and `tactiql check` fails when it is stale. The
// example's own tests run Vitest with the tactiql plugin, which must not write it (a write there
// would hide a stale one from the `tactiql check` after it): this holds the committed file to what
// the compiler writes, whatever ran before. On the same compile, each example's persisted manifest
// is the one its app modules make: emptying its test modules (whatever they read) changes no id.
describe("every example's committed snapshot", () => {
  const examples = join(here, '..', '..', '..', 'examples');
  it.each(readdirSync(examples).filter((name) => existsSync(join(examples, name, 'tactiql.operations.graphql'))))(
    'is current in the %s example, also written a step at a time, and its manifest the same without its test modules',
    async (name) => {
      const compiler = await Compiler.create({ ...(await loadConfig(join(examples, name))), backend: 'typescript' });
      try {
        // As a dev server writes it, first: a step at a time, other modules analysed between the steps as its requests
        // would have them (last first), the file committed all the same.
        const others = [...compiler.sourceFiles()];
        const tracker = new SnapshotTracker(compiler);
        const steps = (function* () {
          return yield* tracker.resetSteps(yield* compiler.checkSteps());
        })();
        let stepped;
        for (let index = 0; ; index++) {
          const step = steps.next();
          if (step.done) {
            stepped = step.value;
            break;
          }
          if (index % 3 === 0 && others.length) compiler.analyze(others.pop()!);
        }
        expect(renderSnapshot(stepped!), `examples/${name}/tactiql.operations.graphql, written a step at a time`).toBe(
          readFileSync(join(examples, name, 'tactiql.operations.graphql'), 'utf8'),
        );
        const result = compiler.check();
        expect(result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([]);
        const state = snapshotState(compiler, result.operations)!;
        expect(state.current, `examples/${name}/tactiql.operations.graphql is stale: run tactiql codegen there`).toBe(
          state.text,
        );
        expect(result.diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1320')).toEqual([]);
        const tests = compiler.sourceFiles().filter((file) => compiler.testOnly(file));
        compiler.update({ overlay: Object.fromEntries(tests.map((file) => [file, 'export {};\n'])) });
        expect(compiler.check().manifest).toEqual(result.manifest);
      } finally {
        compiler.close();
      }
      // A cold check of the example and one without its test modules: up to 9.0 s user + sys CPU alone for next, 3.4 for todos (Dec 21).
    },
    compileLimit(10),
  );
});

describe('the bound of a list, in the snapshot and in tactiql diff', () => {
  const header = '# ListQuery · query · src/List.tsx › List · id 000000000000';
  /** A one-operation snapshot of todos with comments under them, written as the file is. */
  const file = (todos: string, comments: string, todosNote: string, commentsNote: string, product: string) =>
    parseSnapshot(
      [
        header,
        'query ListQuery {',
        `  ${todos} {  # list · ${todosNote}`,
        `    ${comments} {  # list · ${commentsNote} · per item of ${todos}${product}`,
        `      body  # per item of ${todos} › ${comments}${product}`,
        '    }',
        `    id  # per item of ${todos} · key`,
        '  }',
        '}',
        '',
      ].join('\n'),
    );
  const headlines = (before: Snapshot, after: Snapshot) =>
    formatDiff(diffSnapshots(before, after), BASE)
      .split('\n')
      .filter((line) => line.startsWith('  ~ '));

  it('says a changed limit as a change of cost: up to, and at most for the lists under it', () => {
    const fifty = file('todos(limit: 50)', 'comments(first: 5)', 'up to 50', 'up to 5', ' · at most 250');
    const more = file('todos(limit: 500)', 'comments(first: 5)', 'up to 500', 'up to 5', ' · at most 2500');
    expect(headlines(fifty, more)).toEqual([
      '  ~ todos(limit: 50) → todos(limit: 500)   up to 50 → 500 · at most 250 → 2500',
    ]);
    expect(headlines(fifty, file('todos', 'comments(first: 5)', 'unbounded', 'up to 5', ''))).toEqual([
      '  ~ todos(limit: 50) → todos   up to 50 → unbounded',
    ]);
    expect(headlines(fifty, file('todos(limit: $limit)', 'comments(first: 5)', 'up to $limit', 'up to 5', ''))).toEqual(
      ['  ~ todos(limit: 50) → todos(limit: $limit)   up to 50 → up to $limit'],
    );
    // The guide says it in these words.
    const guide = readFileSync(join(here, '..', '..', '..', 'docs', 'guide', 'costs.md'), 'utf8').replace(/\s+/g, ' ');
    expect(guide).toContain(`\`${headlines(fifty, more)[0]!.slice(2).replace(/\s+/g, ' ')}\``);
  });

  it("shows the guide's lines of the todos example's snapshot as they are there", () => {
    const guide = readFileSync(join(here, '..', '..', '..', 'docs', 'guide', 'costs.md'), 'utf8');
    const block = /From the todos example's snapshot:\n\n```text\n([\s\S]*?)```/.exec(guide)![1]!.trimEnd().split('\n');
    const lines = readFileSync(join(here, '..', '..', '..', 'examples', 'todos', 'tactiql.operations.graphql'), 'utf8')
      .split('\n')
      .map((line) => line.trim());
    expect(block.length).toBeGreaterThan(2);
    for (const line of block) expect(lines, line).toContain(line);
    expect(block.join('\n')).toMatch(/unbounded[\s\S]*up to \$limit/);
  });
});

// A query's `open` names each link by the type it is on and its response key (the run time looks
// for it null there): not in the snapshot, which has what `tactiql print` says of it. With Graphcache
// its words name the place (`when it shows no Order at Customer.activeOrder`, where the compiler
// before said `when it holds no Order`): the file changes once, the same at every compile after,
// and `tactiql diff` has no change to tell, every query being asked again before and after.
describe('the words of a null link on Graphcache', () => {
  const roots: string[] = [];
  afterAll(() => roots.forEach((each) => rmSync(each, { recursive: true, force: true })));
  const compiled = async () => {
    mkdirSync(scratch, { recursive: true });
    const root = realpathSync(mkdtempSync(join(scratch, 'null-links-')));
    roots.push(root);
    cpSync(join(here, 'fixtures', 'null-links'), root, { recursive: true });
    const config = resolveConfig({
      root,
      schema: 'schema.graphql',
      mutationResults: 'shared',
      backend: 'typescript',
      graphcache: true,
    });
    writeSchemaModule(config);
    const compiler = await Compiler.create(config);
    try {
      return renderSnapshot(snapshotOf(compiler, compiler.check().operations));
    } finally {
      compiler.close();
    }
  };

  it(
    'change the file once and cost nothing tactiql diff tells',
    async () => {
      const text = await compiled();
      expect(await compiled()).toBe(text);
      const previous = text.replace(/when it shows no (\w+) (?:at|in) [^:]+:/g, 'when it holds no $1:');
      // Each of the eight queries, after the two calls that ask for a null place (`add`, and `cancelSaying`; `cancel` removes the order).
      expect(text.split('\n').filter((line, at) => line !== previous.split('\n')[at])).toHaveLength(16);
      expect(diffSnapshots(parseSnapshot(previous), parseSnapshot(text)).operations).toEqual([]);
      expect(diffSnapshots(parseSnapshot(text), parseSnapshot(text)).operations).toEqual([]);
    },
    compileLimit(5),
  );
});

// A call that removes an object (`remove`): the object belongs in no list or link, so an empty one
// is not asked for it (the run time's rule, and print, leave it out). The snapshot says the same.
describe('a call that removes an object, on Graphcache', () => {
  let root: string | undefined;
  afterAll(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it(
    "lists the removed object's ask, not an empty list of its type",
    async () => {
      mkdirSync(scratch, { recursive: true });
      root = realpathSync(mkdtempSync(join(scratch, 'removes-')));
      cpSync(join(here, 'fixtures', 'patch-print'), root, { recursive: true });
      const config = resolveConfig({
        root,
        schema: 'schema.graphql',
        mutationResults: 'shared',
        backend: 'typescript',
        graphcache: true,
      });
      writeSchemaModule(config);
      const compiler = await Compiler.create(config);
      try {
        const text = renderSnapshot(snapshotOf(compiler, compiler.check().operations));
        const after = (call: string) => {
          const block = text.slice(text.indexOf(`# calls_${call}_`));
          return block
            .slice(0, block.indexOf('\n\n'))
            .split('\n')
            .find((line) => line.startsWith('# after this mutation: TicketsQuery:'));
        };
        // deleteTicket with `remove`: the removed ticket's own ask alone.
        expect(after('besideRemove')).toBe(
          '# after this mutation: TicketsQuery: asked again: when it holds the ticket the call removes: Ticket removed',
        );
        // A call that returns a ticket it does not remove: the empty list is asked.
        expect(after('besideOptimistic')).toBe(
          '# after this mutation: TicketsQuery: asked again: when it holds no Ticket: list of Ticket',
        );
      } finally {
        compiler.close();
      }
    },
    compileLimit(3),
  );
});
