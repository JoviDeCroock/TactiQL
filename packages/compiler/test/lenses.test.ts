/**
 * An editor's lenses (`lensesIn`, `resolveLens`): one above each place a module starts a request or its reads make a
 * fragment, with the fields, the lists and their bounds in the snapshot's words (a test holds each bound to the
 * operations snapshot's notes), the operation's persisted id, and a fragment's operations in the second stage.
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  Compiler,
  lensesIn,
  parseSnapshot,
  renderSnapshot,
  resolveConfig,
  resolveLens,
  snapshotOf,
  writeSchemaModule,
  type BackendName,
  type Lens,
} from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures', 'app');
const scratch = join(here, '.scratch');

const FILES: Record<string, string> = {
  'List.tsx': `import { startQuery } from './graphql';
import { Row } from './Row';

export function List() {
  const query = startQuery();
  return (
    <ul>
      {query.todos({ limit: 50 }).map((todo) => <Row key={todo.id} todo={todo} />)}
      {query.search({ text: 'a' }).map((result) => <li key={result.__typename}>{result.__typename === 'Todo' ? result.text : result.name}</li>)}
    </ul>
  );
}
`,
  'Row.tsx': `import type { Todo } from './graphql';

export function Row({ todo }: { todo: Todo }) {
  return (
    <li>
      {todo.text} {todo.tags.join(', ')}
      {todo.comments({ first: 5 }).map((comment) => <i key={comment.id}>{comment.body}</i>)}
    </li>
  );
}
`,
  'Add.tsx': `import { startMutation } from './graphql';

export function Add() {
  const mutation = startMutation();
  return <button onClick={async () => console.log((await mutation.addTodo({ text: 'x' })).id)}>Add</button>;
}
`,
  'AddForUsers.tsx': `import { startMutation } from './graphql';

export function AddForUsers() {
  const mutation = startMutation();
  return <button onClick={async () => console.log((await mutation.addTodo({ text: 'y' }, { refetch: ['User'] })).id)}>Add</button>;
}
`,
  'AddQuietly.tsx': `import { startMutation } from './graphql';

export function AddQuietly() {
  const mutation = startMutation();
  return <button onClick={async () => console.log((await mutation.addTodo({ text: 'z' }, { refetch: false })).id)}>Add</button>;
}
`,
  'Clear.tsx': `import { startMutation } from './graphql';

export function Clear() {
  const mutation = startMutation();
  return <button onClick={() => mutation.clearCompleted()}>Clear</button>;
}
`,
};

// One backend: a lens prints what the module's reads, the operations and the snapshot say; the analysis that finds
// those reads is compared on both backends by compiler.test.ts and reads.test.ts.
describe.each<BackendName>(['typescript'])('lenses on %s', (backend) => {
  let root: string;
  let compiler: Compiler;
  const file = (name: string) => join(root, 'src', name);
  beforeAll(async () => {
    mkdirSync(scratch, { recursive: true });
    root = realpathSync(mkdtempSync(join(scratch, 'lenses-')));
    copyFileSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
    copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
    mkdirSync(join(root, 'src'));
    for (const name of ['jsx.d.ts', 'modules.d.ts', 'react.d.ts'])
      copyFileSync(join(fixture, 'src', name), join(root, 'src', name));
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    for (const [name, text] of Object.entries(FILES)) writeFileSync(join(root, 'src', name), text);
    const config = resolveConfig({ root, schema: 'schema.graphql', backend });
    writeSchemaModule(config);
    compiler = await Compiler.create(config);
  }, compileLimit(2));
  afterAll(() => {
    compiler?.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("says above each request its fields, lists and id, and above each fragment its fields, without a check; a fragment's operations when resolved", () => {
    const text = (name: string, lens: Lens) => FILES[name]!.slice(lens.start, lens.end);
    // The first stage makes no check: the modules' analyses and their own operations linked.
    const check = compiler.check;
    compiler.check = () => {
      throw new Error('the first stage checked the project');
    };
    let list: Lens[], row: Lens[], add: Lens[];
    try {
      list = lensesIn(compiler, file('List.tsx'))!;
      row = lensesIn(compiler, file('Row.tsx'))!;
      add = lensesIn(compiler, file('Add.tsx'))!;
    } finally {
      compiler.check = check;
    }
    expect(list.map((lens) => [lens.kind, lens.name, lens.title])).toEqual([
      // The fields by response path (a union's id once), each list with none under it on its own, as the snapshot notes it.
      [
        'operation',
        'ListQuery',
        'ListQuery · query · 11 fields · unbounded search; up to 50 todos · up to 5 comments each · at most 250',
      ],
    ]);
    expect(row.map((lens) => [lens.kind, lens.name, lens.title, text('Row.tsx', lens).slice(0, 20)])).toEqual([
      // Its own fields (a comment's key among them), not where it is spread: that is the second stage.
      ['fragment', 'Row_todo', 'fragment Row_todo on Todo · 5 fields read here', 'export function Row('],
    ]);
    expect(row[0]!.operations).toBeUndefined();
    expect(add.map((lens) => [lens.kind, lens.name, lens.title, text('Add.tsx', lens)])).toEqual([
      // A mutation's response: addTodo and its key.
      [
        'operation',
        'Add_addTodoMutation',
        'Add_addTodoMutation · mutation · 2 fields',
        "mutation.addTodo({ text: 'x' })",
      ],
    ]);
    // The second stage, for one lens.
    const resolved = resolveLens(compiler, file('Row.tsx'), row[0]!.name)!;
    // Where it is spread: per item of the list, as the hover says it.
    expect(resolved.title).toBe('fragment Row_todo on Todo · 5 fields read here · in ListQuery (up to 50 todos)');
    const listQuery = compiler.check().operations.find((operation) => operation.name === 'ListQuery')!;
    expect(resolved.operations).toEqual([
      { name: 'ListQuery', kind: 'query', file: file('List.tsx'), id: listQuery.id, bound: 'up to 50 todos' },
    ]);
    // Its ids are the operations' persisted ids, as a check gives them.
    const operations = compiler.check().operations;
    for (const lens of [...list, ...add].filter((each) => each.kind === 'operation')) {
      expect(lens.id).toBe(operations.find((operation) => operation.name === lens.name)!.id);
    }
    expect(lensesIn(compiler, file('Row.tsx'), { operations: true })).toEqual([resolved]);
    expect([...compiler.textReads().unattributed.keys()]).toEqual([]);
  });

  it('says after a mutation, when resolved, what the snapshot says each query does after it: asked again, not asked again, nothing', () => {
    // Stage one says nothing of it.
    expect(lensesIn(compiler, file('Add.tsx'))![0]!.after).toBeUndefined();
    const snapshot = parseSnapshot(renderSnapshot(snapshotOf(compiler, compiler.check().operations)));
    const titles: string[] = [];
    const lines: string[][] = [];
    for (const name of ['Add.tsx', 'AddForUsers.tsx', 'AddQuietly.tsx', 'Clear.tsx']) {
      const [stage1] = lensesIn(compiler, file(name))!;
      const lens = resolveLens(compiler, file(name), stage1!.name)!;
      const section = snapshot.operations.find((operation) => operation.name === lens.name)!;
      // One source: the snapshot's own lines, every one counted once in the title.
      expect(lens.after!.lines).toEqual(section.after);
      expect(lens.after!.asked.length + lens.after!.patched.length + lens.after!.notAsked.length).toBe(
        section.after.length,
      );
      expect(lensesIn(compiler, file(name), { operations: true })![0]!.after).toEqual(lens.after);
      titles.push(lens.title.slice(lens.title.indexOf(' · after it')));
      lines.push(lens.after!.lines);
    }
    expect(titles).toEqual([
      ' · after it: 1 query asked again',
      ' · after it: 1 query asked again',
      ' · after it: 1 not asked again',
      ' · after it: nothing asked again',
    ]);
    expect(lines).toEqual([
      ['ListQuery: asked again: list of Todo'],
      // refetch names a type the list holds (search: a User): asked again for it.
      ["ListQuery: asked again: refetch: ['User'] names User"],
      ['ListQuery: not asked again: refetch: false'],
      // A count: no object of any query.
      [],
    ]);
  });

  it('gives each list the bound the operations snapshot notes on it: up to, per item of, at most, unbounded', () => {
    const snapshot = parseSnapshot(renderSnapshot(snapshotOf(compiler, compiler.check().operations)));
    let checked = 0;
    for (const lens of lensesIn(compiler, file('List.tsx'))!.filter((each) => each.kind === 'operation')) {
      const operation = snapshot.operations.find((each) => each.name === lens.name)!;
      // The snapshot's fields by the fields on the way, as it prints them: without an alias and directives.
      const byFields = new Map<string, string[]>();
      const stack: string[] = [];
      for (const field of operation.fields) {
        stack.length = field.depth - 1;
        const inline = field.text.startsWith('... on ');
        stack.push(inline ? '' : field.text.replace(/^[_A-Za-z]\w*: /, '').replace(/ @[\s\S]*$/, ''));
        if (!inline) byFields.set(stack.filter(Boolean).join(' › '), field.notes);
      }
      for (const { fields, bound } of lens.lists) {
        const notes = byFields.get(fields.join(' › '))!;
        expect(notes, fields.join(' › ')).toBeDefined();
        const own = bound.steps.at(-1)!;
        expect(notes).toContain(
          own.by === 'argument' ? `up to ${own.limit}` : own.by === 'variable' ? `up to $${own.variable}` : 'unbounded',
        );
        const above = bound.steps.slice(0, -1).map((step) => step.label);
        if (above.length) expect(notes).toContain(`per item of ${above.join(' › ')}`);
        else expect(notes.some((note) => note.startsWith('per item of '))).toBe(false);
        if (bound.steps.length > 1 && bound.atMost !== undefined) expect(notes).toContain(`at most ${bound.atMost}`);
        else expect(notes.some((note) => note.startsWith('at most '))).toBe(false);
        checked++;
      }
    }
    expect(checked).toBe(2);
  });
});
