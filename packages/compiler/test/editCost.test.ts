/**
 * What an edit costs, in the editor (`editCost`): `tactiql diff`'s own lines for the operations a module starts (first
 * stage, no check, partial) and for those its fragments are part of and the mutations it changes (second stage), held
 * to `tactiql diff` of the whole project against the same base.
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  Compiler,
  decidedElsewhere,
  diffSnapshots,
  editCost,
  formatDiff,
  namesakesIn,
  NOT_COUNTED,
  operationLines,
  parseSnapshot,
  renderSnapshot,
  resolveConfig,
  snapshotOf,
  writeSchemaModule,
  type BackendName,
  type EditCost,
} from '../src/index.ts';
import { countRequests } from '../bench/app.ts';
import { runtimeStub } from './projectRuntime.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures', 'app');
const scratch = join(here, '.scratch');
const BASE = { ref: 'origin/main', commit: '0123456789abcdef', mergeBase: true };

const APP: Record<string, string> = {
  'List.tsx': `import { startQuery } from './graphql';
import { Row } from './Row';

export function List() {
  const todos = startQuery().todos({ limit: 50 });
  return <ul>{todos.map((todo) => <Row key={todo.id} todo={todo} />)}</ul>;
}
`,
  'Row.tsx': `import type { Todo } from './graphql';

export function Row({ todo }: { todo: Todo }) {
  return <li>{todo.text}</li>;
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

const replace = (file: string, from: string, to: string): Record<string, string> => {
  if (!APP[file]!.includes(from)) throw new Error(`${file} has no ${from}`);
  return { [file]: APP[file]!.replace(from, to) };
};

// One backend: the lines are tactiql diff's, printed from the module's reads and the whole check's operations; the
// analysis that finds those reads is compared on both backends by compiler.test.ts and reads.test.ts.
describe.each<BackendName>(['typescript'])('what an edit costs, on %s', (backend) => {
  let root: string;
  let compiler: Compiler;
  let base: string;
  const path = (name: string) => join(root, 'src', name);
  /** Writes the project as the base with these files replaced, and tells the compiler. */
  const edit = (files: Record<string, string>) => {
    const changed: string[] = [];
    for (const [name, text] of Object.entries({ ...APP, ...files })) {
      changed.push(path(name));
      writeFileSync(path(name), text);
    }
    compiler.update({ changed });
  };
  /** The first stage, with a check made to fail. */
  const firstStage = (name: string, against = base): EditCost[] => {
    const check = compiler.check;
    compiler.check = () => {
      throw new Error('the first stage checked the project');
    };
    try {
      return editCost(compiler, path(name), against)!;
    } finally {
      compiler.check = check;
    }
  };
  /** `tactiql diff` of the whole project against the base. */
  const whole = () =>
    diffSnapshots(parseSnapshot(base), snapshotOf(compiler, compiler.check().operations), namesakesIn(compiler));

  beforeAll(async () => {
    mkdirSync(scratch, { recursive: true });
    root = realpathSync(mkdtempSync(join(scratch, 'edit-cost-')));
    copyFileSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
    copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
    mkdirSync(join(root, 'src'));
    for (const name of ['jsx.d.ts', 'modules.d.ts', 'react.d.ts'])
      copyFileSync(join(fixture, 'src', name), join(root, 'src', name));
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    for (const [name, text] of Object.entries(APP)) writeFileSync(path(name), text);
    const config = resolveConfig({ root, schema: 'schema.graphql', backend, mutationResults: 'shared' });
    writeSchemaModule(config);
    compiler = await Compiler.create(config);
    base = renderSnapshot(snapshotOf(compiler, compiler.check().operations));
  }, compileLimit(2));
  afterAll(() => {
    compiler?.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  /**
   * Each entry's lines are `tactiql diff`'s for its operation, word for word (in `formatDiff`'s text too): the second
   * stage's whole, the first stage's without what other modules decide.
   */
  const agrees = (entries: readonly EditCost[], partial: boolean) => {
    const diff = whole();
    const printed = formatDiff(diff, BASE);
    for (const entry of entries) {
      const operation = diff.operations.find((each) => each.name === entry.operation);
      if (!operation) {
        expect(entry.lines, entry.operation).toEqual([]);
        continue;
      }
      if (!partial) {
        expect(entry.lines).toEqual(operationLines(operation));
        expect(printed).toContain(entry.lines.join('\n'));
        continue;
      }
      const own = operation.changes.filter((change) => !decidedElsewhere(change));
      expect(entry.changes).toEqual(own);
      if (entry.kind === 'query')
        expect(entry.lines).toEqual(own.length || operation.id ? operationLines({ ...operation, changes: own }) : []);
      expect(entry).toMatchObject({ partial: true, note: NOT_COUNTED });
    }
  };

  it('says a request whose list asks fewer items in the module that starts it, without a check', () => {
    edit(replace('List.tsx', 'limit: 50', 'limit: 20'));
    const first = firstStage('List.tsx');
    // In tactiql diff's words, the persisted id with them.
    expect(first.map((entry) => [entry.operation, entry.status, entry.lines])).toEqual([
      [
        'ListQuery',
        'changed',
        [
          'ListQuery   src/List.tsx:5',
          '  ~ todos(limit: 50) → todos(limit: 20)   up to 50 → 20',
          expect.stringMatching(/^ {2}persisted id {2}\w{12} → \w{12}$/),
        ],
      ],
    ]);
    agrees(first, true);
    agrees(editCost(compiler, path('List.tsx'), base, { operations: true })!, false);
  });

  it("says in the second stage what a fragment's module adds to the requests it is part of", () => {
    edit(replace('Row.tsx', '{todo.text}', "{todo.text}{todo.done ? ' ✓' : ''}"));
    expect(firstStage('Row.tsx')).toEqual([]);
    const second = editCost(compiler, path('Row.tsx'), base, { operations: true })!;
    expect(second.map((entry) => [entry.operation, entry.status, entry.lines])).toEqual([
      [
        'ListQuery',
        'changed',
        [
          'ListQuery   src/List.tsx:5',
          '  + done   per item of todos(limit: 50)',
          '      read at src/Row.tsx:4 · from src/List.tsx:6 `todo`',
          expect.stringMatching(/^ {2}persisted id /),
        ],
      ],
    ]);
    agrees(second, false);
  });

  it('leaves what a mutation asks again after it to the second stage, and says so', () => {
    edit(replace('Add.tsx', "mutation.addTodo({ text: 'x' })", "mutation.addTodo({ text: 'x' }, { refetch: false })"));
    const first = firstStage('Add.tsx');
    expect(first.map((entry) => [entry.operation, entry.lines, entry.partial, entry.note])).toEqual([
      ['Add_addTodoMutation', [], true, NOT_COUNTED],
    ]);
    const second = editCost(compiler, path('Add.tsx'), base, { operations: true })!;
    expect(second.map((entry) => [entry.operation, entry.status, entry.lines, entry.partial])).toEqual([
      [
        'Add_addTodoMutation',
        'changed',
        [
          'Add_addTodoMutation (mutation)   src/Add.tsx:5',
          '  ~ ListQuery is not asked again after it now: refetch: false (was asked again: list of Todo)',
        ],
        undefined,
      ],
    ]);
    agrees(second, false);
  });

  it('names in the second stage the mutation whose refetch a read in the module changes', () => {
    edit(replace('Page.tsx', '<h1>{todo?.text}</h1>', '<h1>{todo?.text} ({todo?.comments({ first: 2 }).length})</h1>'));
    const first = firstStage('Page.tsx');
    agrees(first, true);
    expect(first.map((entry) => [entry.operation, entry.lines])).toEqual([
      [
        'PageQuery',
        [
          'PageQuery   src/Page.tsx:4',
          '  + comments(first: 2) { id }   up to 2 · in todo(id: $id)',
          '      read at src/Page.tsx:5',
          expect.stringMatching(/^ {2}persisted id /),
        ],
      ],
    ]);
    const second = editCost(compiler, path('Page.tsx'), base, { operations: true })!;
    // The mutation in another module: it asks the page again now, and its response no longer selects the page's text.
    expect(second.map((entry) => [entry.operation, entry.status, entry.lines])).toEqual([
      ['PageQuery', 'changed', first[0]!.lines],
      [
        'Add_addTodoMutation',
        'changed',
        [
          'Add_addTodoMutation (mutation)   src/Add.tsx:5',
          '  ~ PageQuery is asked again after it: when it holds the todo: reads Todo.comments(first:), reads Todo.text (was patched)',
          '  - text   in addTodo(text: "x")',
          expect.stringMatching(/^ {2}persisted id /),
        ],
      ],
    ]);
    agrees(second, false);
    expect([...compiler.textReads().unattributed.keys()]).toEqual([]);
  });

  it('answers the second stage from a whole check held for the current texts, without checking again; a repeat makes nothing new', () => {
    edit(replace('Row.tsx', '{todo.text}', "{todo.text}{todo.done ? ' ✓' : ''}"));
    compiler.check();
    const requests = countRequests(compiler);
    const made = { checks: 0, links: 0, requests: 0 };
    const { check, link } = compiler;
    compiler.check = (...args) => (made.checks++, check.apply(compiler, args));
    compiler.link = (...args) => (made.links++, link.apply(compiler, args));
    const counted = () => ({ ...made, requests: [...requests.values()].reduce((sum, count) => sum + count, 0) });
    try {
      // The first: the snapshot of the held check's operations and its diff against the base (every module's reads).
      const first = editCost(compiler, path('Row.tsx'), base, { operations: true })!;
      expect(first.map((entry) => entry.operation)).toEqual(['ListQuery']);
      expect(counted().checks).toBe(0);
      const after = counted();
      // Then a lookup, also of another module.
      expect(editCost(compiler, path('Row.tsx'), base, { operations: true })).toEqual(first);
      expect(editCost(compiler, path('Page.tsx'), base, { operations: true })).toEqual([
        expect.objectContaining({ operation: 'PageQuery', status: 'unchanged' }),
      ]);
      expect(counted()).toEqual(after);
    } finally {
      compiler.check = check;
      compiler.link = link;
    }
  });

  it('makes every operation of a project without a committed snapshot a new request', () => {
    edit({});
    // The whole request is the cost.
    expect(firstStage('List.tsx', '').map((entry) => [entry.operation, entry.status, entry.lines[1]])).toEqual([
      ['ListQuery', 'added', '  new request: todos(limit: 50) { id text }'],
    ]);
  });
});
