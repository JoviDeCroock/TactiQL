/**
 * What an editor asks of reads (reads.ts): the read at a position, or every read in a range, what it selects, where it
 * lands and the operations that fetch it because of it; every read of a field in the project. All plain data.
 */
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, fieldReads, loadConfig, readAt, readsIn, resolveConfig, UnknownCoordinate, type BackendName } from '../src/index.ts';

const here = import.meta.dirname;
const todos = join(here, '..', '..', '..', 'examples', 'todos');
const app = join(here, 'fixtures', 'app');
const soundness = join(here, 'fixtures', 'soundness');

/** The offset of the `nth` occurrence of a text in a file, plus `delta`. */
function offsetOf(file: string, text: string, delta = 0, nth = 0): number {
  const source = readFileSync(file, 'utf8');
  let at = -1;
  for (let index = 0; index <= nth; index++) at = source.indexOf(text, at + 1);
  if (at < 0) throw new Error(`${file} has no "${text}"`);
  return at + delta;
}

describe.each<BackendName>(['typescript', 'tsrs'])('the reads of a module, from its analysis, on %s', (backend) => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create({ ...(await loadConfig(todos)), backend });
  }, compileLimit(3));
  afterAll(() => compiler.close());
  const item = join(todos, 'src', 'TodoItem.tsx');

  it('gives the read at a position: its range, the field with the names of its arguments, and where it lands', () => {
    // Inside the argument list of `user.avatar({ size: 24 })`: the read of avatar.
    const read = readAt(compiler, item, offsetOf(item, 'size: 24'))!;
    expect(read).toMatchObject({
      file: item,
      text: 'user.avatar({ size: 24 })',
      at: offsetOf(item, 'avatar({ size: 24 })'),
      kind: 'read',
      coordinates: [{ type: 'User', field: 'avatar', arguments: ['size'] }],
      roots: [{ kind: 'fragment', name: 'TodoItem_Avatar_user', file: item, path: [expect.stringMatching(/^avatar_/)] }],
      diagnostics: [],
    });
    expect(read.end - read.start).toBe(read.text.length);
    // Plain data: no nodes, no functions.
    expect(JSON.parse(JSON.stringify(read))).toEqual(read);
    expect(readAt(compiler, item, 0)).toBeUndefined();
  });

  it('names the fragment of the component a read hands data to', () => {
    const read = readAt(compiler, item, offsetOf(item, 'user={todo.author}', 'user={'.length))!;
    expect(read).toMatchObject({ text: 'todo.author', coordinates: [{ type: 'Todo', field: 'author', arguments: [] }] });
    expect(read.passes).toEqual([expect.objectContaining({ fragment: 'TodoItem_Avatar_user', file: item })]);
  });

  it('adds, when asked, every operation that fetches the field because of the read, with what it sends', () => {
    const at = offsetOf(item, 'avatar({ size: 24 })');
    const fast = readAt(compiler, item, at)!;
    expect(fast.operations).toBeUndefined();
    const read = readAt(compiler, item, at, { operations: true })!;
    expect({ ...read, operations: undefined, diagnostics: [] }).toEqual({ ...fast, operations: undefined, diagnostics: [] });
    const list = join(todos, 'src', 'TodoList.tsx');
    expect(read.operations).toContainEqual({
      name: 'TodoListQuery',
      kind: 'query',
      file: list,
      start: offsetOf(list, 'startQuery()'),
      end: offsetOf(list, 'startQuery()', 'startQuery()'.length),
      via: ['TodoItem_todo', 'TodoItem_Avatar_user'],
      path: [expect.stringMatching(/^todos_/), 'author', expect.stringMatching(/^avatar_/)],
      sent: ['size: 24'],
    });
    expect(JSON.parse(JSON.stringify(read))).toEqual(read);
    expect(readsIn(compiler, item, 0, 1e9, { operations: true }).every((each) => each.operations!.length > 0)).toBe(true);
  });

  it('gives every read in a range, in source order', () => {
    const text = compiler.analyze(item)!.sourceText;
    const reads = readsIn(compiler, item, 0, text.length);
    expect(reads.length).toBeGreaterThan(5);
    expect(reads.map((read) => read.at)).toEqual(reads.map((read) => read.at).sort((a, b) => a - b));
    expect(reads.map((read) => read.text)).toEqual(expect.arrayContaining(['user.name', 'todo.text', 'todo.author.id']));
    // A range holds the reads that start in it.
    const start = offsetOf(item, 'user.name');
    expect(readsIn(compiler, item, start, start + 'user.name'.length).map((read) => read.text)).toEqual(['user.name']);
  });
});

describe.each<BackendName>(['typescript', 'tsrs'])('reads an editor asks about in the fixtures, on %s', (backend) => {
  it('says the argument a read is computed for, and what an untraced read would select', async () => {
    const own = await Compiler.create(resolveConfig({ root: app, schema: 'schema.graphql', backend }));
    try {
      const hooks = join(app, 'src', 'actionHooks.ts');
      expect(readAt(own, hooks, offsetOf(hooks, 'todo.id', 5))).toMatchObject({
        text: 'todo.id',
        argumentOf: { argument: 'id', root: { kind: 'operation', name: 'actionHooks_useRemoveTodo_deleteTodoMutation' }, text: "todo.done ? todo.id : ''" },
      });
      // A read behind a guard: when its operation fetches it, as `why --brief` and `print --fields` say it.
      const conditions = join(app, 'src', 'conditions.tsx');
      const guarded = readAt(own, conditions, offsetOf(conditions, 'todo.author?.name', 'todo.author?.'.length), { operations: true })!;
      expect(guarded.text).toBe('todo.author?.name');
      expect(guarded.operations).toEqual([expect.objectContaining({
        name: 'conditions_ConditionalQuery',
        via: [],
        path: ['todos_63f06fd0', 'author', 'name'],
        when: '($showAuthor) or ($details)',
      })]);
      expect(readAt(own, conditions, offsetOf(conditions, 'todo.text', 5), { operations: true })!.operations).toEqual([
        expect.not.objectContaining({ when: expect.anything() }),
      ]);
    } finally {
      own.close();
    }
    const sound = await Compiler.create(resolveConfig({ root: soundness, schema: 'schema.graphql', backend, keyFields: false }));
    try {
      // `tag\`1\`.text`, with a tag the compiler cannot follow: TACTIQL1001, and the field it would select.
      const tagged = join(soundness, 'src', 'soundness', 'taggedByValue.ts');
      expect(readAt(sound, tagged, offsetOf(tagged, '.text', 1))).toMatchObject({
        text: 'tag`1`.text',
        kind: 'untraced',
        coordinates: [{ type: 'Todo', field: 'text', arguments: [] }],
        roots: [],
        untraced: { text: 'tag`1`' },
        diagnostics: [{ code: 'TACTIQL1001', recipe: 'call-it-by-name' }],
      });
      expect([...sound.textReads().unattributed.keys()], 'read with no frame').toEqual([]);
    } finally {
      sound.close();
    }
  }, compileLimit(4));
});

const copies: string[] = [];
afterAll(() => {
  for (const root of copies) rmSync(root, { recursive: true, force: true });
});

/** The todos example in a directory of its own, `Todo.text` deprecated in its schema. */
function deprecatedCopy(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-reads-')));
  copies.push(root);
  cpSync(todos, root, { recursive: true, filter: (path) => !relative(todos, path).startsWith('node_modules') });
  symlinkSync(join(todos, 'node_modules'), join(root, 'node_modules'));
  const schema = join(root, 'schema.graphql');
  const text = readFileSync(schema, 'utf8');
  const deprecated = text.replace(/(type Todo implements Node \{[^}]*?\n {2}text: String!)/, '$1 @deprecated(reason: "Use title.")');
  if (deprecated === text) throw new Error('the todos schema has no Todo.text to deprecate');
  writeFileSync(schema, deprecated);
  return root;
}

describe.each<BackendName>(['typescript', 'tsrs'])('every read of a field, on %s', (backend) => {
  it('lists the reads of a field with their operations, on the types it is asked about, and says which field is meant when there is none', async () => {
    const root = deprecatedCopy();
    const compiler = await Compiler.create({ ...(await loadConfig(root)), backend });
    try {
      const texts = fieldReads(compiler, 'Todo.text');
      expect(texts.length).toBeGreaterThan(3);
      for (const read of texts) {
        const source = compiler.analyze(read.file)!.sourceText;
        expect(read).toMatchObject({ on: 'Todo', field: 'text', deprecated: 'Use title.', arguments: [] });
        expect(read.operations.length).toBeGreaterThan(0);
        expect(source.slice(read.start, read.end)).toBe(read.text);
        // The line and column of its name, as `why` gives them.
        const lines = source.slice(0, read.at).split('\n');
        expect([read.line, read.column]).toEqual([lines.length, lines.at(-1)!.length + 1]);
      }
      // By file, then position.
      expect(texts).toEqual([...texts].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.at - b.at)));
      expect(JSON.parse(JSON.stringify(texts))).toEqual(texts);
      // Asked of an interface: its field read on each type implementing it.
      expect([...new Set(fieldReads(compiler, 'Node.id').map((read) => read.on))].sort()).toEqual(['Comment', 'Todo', 'User']);
      expect(fieldReads(compiler, 'Todo.id').every((read) => read.on === 'Todo' || read.on === 'Node')).toBe(true);
      // Each read with its own arguments.
      const avatars = fieldReads(compiler, 'User.avatar');
      expect(avatars.length).toBeGreaterThan(0);
      expect(avatars.every((read) => read.arguments.join() === 'size' && read.operations.every((operation) => operation.sent?.[0]?.startsWith('size: ')))).toBe(true);
      expect(() => fieldReads(compiler, 'Todo.texts')).toThrow(UnknownCoordinate);
      expect(() => fieldReads(compiler, 'Todo.texts')).toThrow('Todo has no field "texts": did you mean Todo.text?');
      expect(() => fieldReads(compiler, 'Todoo.text')).toThrow('The schema has no object or interface type "Todoo": did you mean Todo.text?');
      expect([...compiler.textReads().unattributed.keys()], 'read with no frame').toEqual([]);

      // Built once per snapshot: an edit is in the next answer.
      const details = join(root, 'src', 'TodoDetails.tsx');
      const before = readFileSync(details, 'utf8');
      compiler.update({ overlay: { [details]: before.replace('<h3>{todo.text}</h3>', '<h3>{todo.id}</h3>') } });
      expect(fieldReads(compiler, 'Todo.text').filter((read) => read.file === details).length)
        .toBe(texts.filter((read) => read.file === details).length - 1);
    } finally {
      compiler.close();
    }
  }, compileLimit(8));
});
