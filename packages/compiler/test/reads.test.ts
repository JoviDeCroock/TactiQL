/**
 * What an editor asks of reads (reads.ts): the read at a position, or every read in a range, what it selects, where it
 * lands and the operations that fetch it because of it; every read of a field in the project. All plain data.
 */
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, visit } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit, MEASURES } from '../../../vitest.shared.ts';
import { countRequests } from '../bench/app.ts';
import {
  Compiler,
  fieldReads,
  hoverAt,
  loadConfig,
  operationFields,
  readAt,
  readIndex,
  readsIn,
  resolveConfig,
  snapshotOf,
  UnknownCoordinate,
  type BackendName,
  type ReadBecause,
  type ReadOperation,
  type SnapshotField,
  why,
} from '../src/index.ts';
import { copyExample } from './example-copy.ts';
import { withinMeasure } from './measures.ts';

const here = import.meta.dirname;
const examples = join(here, '..', '..', '..', 'examples');
const todos = join(examples, 'todos');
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

const copies: string[] = [];
afterAll(() => {
  for (const root of copies) rmSync(root, { recursive: true, force: true });
});

/** The todos example in a directory of its own, `Todo.text` deprecated in its schema. */
function deprecatedCopy(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-reads-')));
  copies.push(root);
  copyExample(todos, root);
  const schema = join(root, 'schema.graphql');
  const text = readFileSync(schema, 'utf8');
  const deprecated = text.replace(
    /(type Todo implements Node \{[^}]*?\n {2}text: String!)/,
    '$1 @deprecated(reason: "Use title.")',
  );
  if (deprecated === text) throw new Error('the todos schema has no Todo.text to deprecate');
  writeFileSync(schema, deprecated);
  return root;
}

function add(map: Map<string, Set<string>>, key: string, value?: string): void {
  const set = map.get(key) ?? map.set(key, new Set()).get(key)!;
  if (value !== undefined) set.add(value);
}

/**
 * Holds reads.ts to `print --fields` over a project: every row has a reason, and no null test or narrowing of the object
 * itself is named as a guard it ignored; every reason of a row that is code reading the field (`read`, `structural`)
 * is the read `readAt` finds at that position, naming that operation, response path and fragments; every operation a
 * read names has a row there that lists the read; `fieldReads` of a row's field lists each of its reads; the first
 * stage gives each read as the second does, without operations; and nothing is read outside a frame.
 */
function sameAsFields(compiler: Compiler): { rows: number; readRows: number; reads: number; otherType: number } {
  const index = readIndex(compiler);
  const rows = new Map<string, Set<string>>();
  const fields = new Map<string, Set<string>>();
  let count = 0;
  let readRows = 0;
  const unexplained: string[] = [];
  for (const operation of compiler.check().operations) {
    for (const row of operationFields(compiler, operation, index).rows) {
      count++;
      if (!row.because.length) unexplained.push(`${operation.name} ${row.path}`);
      for (const entry of row.because)
        if ('ignoredGuard' in entry && entry.ignoredGuard) expect(entry.ignoredGuard.text).not.toMatch(/__typename/);
      const reads = row.because.filter(
        (entry): entry is ReadBecause => entry.kind === 'read' || entry.kind === 'structural',
      );
      if (reads.length) readRows++;
      for (const entry of reads) {
        const at = `${entry.file}:${entry.line}:${entry.column}`;
        add(rows, at, `${operation.name} ${row.path} ${entry.via.join('>')}`);
        add(fields, `${row.on}.${row.field}`, at);
      }
    }
  }
  expect(unexplained, 'a field fetched for no reason').toEqual([]);
  const found = new Map<string, Set<string>>();
  /** The types each read selects a field on, by position and field (`fieldReads` lists it under those). */
  const typesAt = new Map<string, Set<string>>();
  for (const file of compiler.sourceFiles()) {
    const analysis = compiler.analyze(file);
    if (!analysis || analysis.file !== file) continue;
    for (const read of readsIn(compiler, file, 0, analysis.sourceText.length, { operations: true })) {
      const lines = analysis.sourceText.slice(0, read.at).split('\n');
      const at = `${file}:${lines.length}:${lines.at(-1)!.length + 1}`;
      add(found, at);
      for (const operation of read.operations ?? [])
        add(found, at, `${operation.name} ${operation.path.join('.')} ${operation.via.join('>')}`);
      for (const coordinate of read.coordinates) add(typesAt, `${at} ${coordinate.field}`, coordinate.type);
      // The first stage gives the read as the second does. (Not a place handing data to a structural type, which
      // `readAt` there gives as the read whose landings it adds, nor a read of a value typed like `{ name: string }`,
      // found only with operations.)
      if (read.kind !== 'structural') {
        const fast = readAt(compiler, file, read.at);
        expect([at, fast && { ...fast, diagnostics: [] }]).toEqual([
          at,
          { ...read, operations: undefined, diagnostics: [] },
        ]);
      }
    }
  }
  const missing = [...rows].flatMap(([at, entries]) =>
    [...entries].filter((entry) => !found.get(at)?.has(entry)).map((entry) => `${at} ${entry}`),
  );
  expect(missing, 'a reason print --fields gives that readsIn does not').toEqual([]);
  const extra = [...found].flatMap(([at, entries]) =>
    [...entries].filter((entry) => !rows.get(at)?.has(entry)).map((entry) => `${at} ${entry}`),
  );
  expect(extra, 'an operation readsIn names whose row in print --fields does not list the read').toEqual([]);
  // A row is one response path; selected under inline fragments of several types (`... on Todo { id } ... on User { id }`)
  // it names one of them (`on`), and a read in the other's branch is listed under the type it is read on.
  const listed = (coordinate: string) =>
    new Set(fieldReads(compiler, coordinate).map((read) => `${read.file}:${read.line}:${read.column}`));
  let otherType = 0;
  for (const [coordinate, positions] of fields) {
    const here = listed(coordinate);
    const field = coordinate.slice(coordinate.indexOf('.') + 1);
    const unlisted = [...positions].filter((at) => {
      if (here.has(at)) return false;
      otherType++;
      return ![...(typesAt.get(`${at} ${field}`) ?? [])].some((type) => listed(`${type}.${field}`).has(at));
    });
    expect([coordinate, unlisted]).toEqual([coordinate, []]);
  }
  expect([...compiler.textReads().unattributed.keys()], 'read with no frame').toEqual([]);
  return { rows: count, readRows, reads: found.size, otherType };
}

/** A snapshot's field with the fields under it, `... on Type` lines passed through. */
interface SnapshotNode {
  field: SnapshotField;
  children: SnapshotNode[];
}

/**
 * Each `bound` of the operations every read of a project names against the snapshot: the field at the operation's
 * path has a `per item of` note with the labels of the steps above it (none without steps), and a list field's own step
 * is labelled as its fields' `per item of` ends. Returns how many operations it compared and how many had a bound.
 */
function boundsAsSnapshot(compiler: Compiler): { compared: number; bounded: number; products: number } {
  // The whole check a test before held, if one did: a second would read every module's diagnostics again.
  const linked = (compiler.checkedWhole() ?? compiler.check()).operations;
  const trees = new Map<string, SnapshotNode[]>();
  for (const operation of snapshotOf(compiler, linked).operations) {
    const top: SnapshotNode[] = [];
    const stack: SnapshotNode[][] = [top];
    const base = operation.fields[0]?.depth ?? 0;
    for (const field of operation.fields) {
      const into = stack[field.depth - base]!;
      stack.length = field.depth - base + 1;
      if (field.text.startsWith('... on ')) {
        stack.push(into);
        continue;
      }
      const node = { field, children: [] };
      into.push(node);
      stack.push(node.children);
    }
    if (!trees.has(operation.name)) trees.set(operation.name, top);
  }
  /** The names a response key is an alias of in an operation's document. */
  const aliases = new Map<string, Map<string, Set<string>>>();
  const aliasOf = (operation: string, key: string): string | undefined => {
    let found = aliases.get(operation);
    if (!found) {
      aliases.set(operation, (found = new Map()));
      for (const each of linked.filter((candidate) => candidate.name === operation)) {
        visit(parse(each.document), {
          Field(node) {
            if (node.alias)
              (found!.get(node.alias.value) ?? found!.set(node.alias.value, new Set()).get(node.alias.value)!).add(
                node.name.value,
              );
          },
        });
      }
    }
    const names = found.get(key);
    return names?.size === 1 ? [...names][0] : undefined;
  };
  const perItemOf = (field: SnapshotField) =>
    field.notes
      .find((note) => note.startsWith('per item of '))
      ?.slice('per item of '.length)
      .split(' › ') ?? [];
  const nameOf = (text: string) => /^(?:\w+: )?(\w+)/.exec(text)![1]!;
  const at = (operation: string, path: readonly string[]): SnapshotNode[] | undefined => {
    let nodes = trees.get(operation);
    const out: SnapshotNode[] = [];
    for (const key of path) {
      if (!nodes) return undefined;
      const name = aliasOf(operation, key);
      const node =
        nodes.find((each) => each.field.text.startsWith(`${key}: `)) ??
        nodes.find((each) => nameOf(each.field.text) === key && !/^\w+: /.test(each.field.text)) ??
        (name ? nodes.find((each) => nameOf(each.field.text) === name) : undefined);
      if (!node) return undefined;
      out.push(node);
      nodes = node.children;
    }
    return out;
  };
  const seen = new Set<string>();
  // An operation with an error is never sent, and may select one response key twice with other arguments.
  const failed = new Set(
    linked
      .filter((operation) => operation.diagnostics.some((diagnostic) => diagnostic.severity === 'error'))
      .map((operation) => operation.name),
  );
  let compared = 0;
  let bounded = 0;
  let products = 0;
  const check = (operation: ReadOperation) => {
    const id = `${operation.name} ${operation.path.join('.')}`;
    if (seen.has(id) || !trees.has(operation.name) || failed.has(operation.name)) return;
    seen.add(id);
    // `__typename`, which the snapshot leaves out, is under the lists its siblings are.
    const typename = operation.path.at(-1) === '__typename';
    const nodes = at(operation.name, typename ? operation.path.slice(0, -1) : operation.path);
    expect(nodes, `${id} in the snapshot`).toBeDefined();
    if (typename) {
      const sibling = nodes!.at(-1)!.children[0];
      if (sibling)
        expect([id, (operation.bound?.steps ?? []).map((step) => step.label)]).toEqual([id, perItemOf(sibling.field)]);
      compared++;
      return;
    }
    const field = nodes!.at(-1)!;
    const perItem = perItemOf(field.field);
    const steps = operation.bound?.steps ?? [];
    const own = field.field.notes.includes('list') ? steps.at(-1) : undefined;
    expect([id, steps.slice(0, own ? -1 : undefined).map((step) => step.label)]).toEqual([id, perItem]);
    if (own) {
      expect(own.path, id).toEqual(operation.path);
      const inner = field.children[0] && perItemOf(field.children[0].field).at(-1);
      if (inner) expect([id, own.label]).toEqual([id, inner]);
      // A list of objects says what limits it as the step does.
      if (field.children.length)
        expect([id, field.field.notes[1]]).toEqual([
          id,
          own.by === 'argument' ? `up to ${own.limit}` : own.by === 'variable' ? `up to $${own.variable}` : 'unbounded',
        ]);
    }
    // `at most`: where two or more numbered lists multiply, a list of scalars' own not among them.
    const counted = own && !field.children.length ? steps.slice(0, -1) : steps;
    const product =
      counted.length > 1 && counted.every((step) => step.by === 'argument')
        ? `at most ${counted.reduce((total, step) => total * step.limit!, 1)}`
        : undefined;
    expect([id, field.field.notes.find((note) => note.startsWith('at most '))]).toEqual([id, product]);
    for (const step of steps) {
      expect(step.limit === undefined, `${id} ${step.label}`).toBe(step.by !== 'argument');
      expect(step.variable === undefined, `${id} ${step.label}`).toBe(step.by !== 'variable');
    }
    expect(operation.bound?.atMost, id).toBe(
      steps.length && steps.every((step) => step.by === 'argument')
        ? steps.reduce((product, step) => product * step.limit!, 1)
        : undefined,
    );
    compared++;
    if (operation.bound) bounded++;
    if (operation.bound?.atMost !== undefined) products++;
  };
  for (const file of compiler.sourceFiles()) {
    const analysis = compiler.analyze(file);
    if (!analysis || analysis.file !== file) continue;
    for (const read of readsIn(compiler, file, 0, analysis.sourceText.length, { operations: true }))
      for (const operation of read.operations ?? []) check(operation);
  }
  return { compared, bounded, products };
}

/**
 * The questions on each backend. The fixture app and the todos example are each compiled once for all of them, which only
 * read them: the first questions are asked of a compiler that has checked nothing, the last after a whole check.
 */
// One backend: a report over analyses that soundness.test.ts, compiler.test.ts and fields.test.ts compare on both.
const backend: BackendName = 'tsrs';
describe('reads on tsrs', () => {
  const compilers = new Map<string, Promise<Compiler>>();
  /** The fixture app's or the todos example's compiler. */
  const compilerOf = (root: string): Promise<Compiler> => {
    let compiler = compilers.get(root);
    if (!compiler) {
      compiler =
        root === app
          ? Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }))
          : loadConfig(root).then((config) => Compiler.create({ ...config, backend }));
      compilers.set(root, compiler);
    }
    return compiler;
  };
  afterAll(async () => {
    for (const compiler of compilers.values()) (await compiler).close();
  });

  describe('the reads of a module, from its analysis', () => {
    let compiler: Compiler;
    beforeAll(async () => {
      compiler = await compilerOf(todos);
    }, compileLimit(3));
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
        roots: [
          { kind: 'fragment', name: 'TodoItem_Avatar_user', file: item, path: [expect.stringMatching(/^avatar_/)] },
        ],
        diagnostics: [],
      });
      expect(read.end - read.start).toBe(read.text.length);
      // Plain data: no nodes, no functions.
      expect(JSON.parse(JSON.stringify(read))).toEqual(read);
      expect(readAt(compiler, item, 0)).toBeUndefined();
    });

    it('names the fragment of the component a read hands data to', () => {
      const read = readAt(compiler, item, offsetOf(item, 'user={todo.author}', 'user={'.length))!;
      expect(read).toMatchObject({
        text: 'todo.author',
        coordinates: [{ type: 'Todo', field: 'author', arguments: [] }],
      });
      expect(read.passes).toEqual([expect.objectContaining({ fragment: 'TodoItem_Avatar_user', file: item })]);
    });

    it('adds, when asked, every operation that fetches the field because of the read, with what it sends', () => {
      const at = offsetOf(item, 'avatar({ size: 24 })');
      const fast = readAt(compiler, item, at)!;
      expect(fast.operations).toBeUndefined();
      const read = readAt(compiler, item, at, { operations: true })!;
      expect({ ...read, operations: undefined, diagnostics: [] }).toEqual({
        ...fast,
        operations: undefined,
        diagnostics: [],
      });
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
        // Under `todos(limit: $limit)`: limited by a variable, so no number.
        bound: {
          steps: [
            {
              path: [expect.stringMatching(/^todos_/)],
              field: 'todos',
              label: 'todos(limit: $limit)',
              variable: 'limit',
              by: 'variable',
            },
          ],
        },
      });
      // A feed's page: `todoPages(after: $after, first: 2)`, whose `edges` are up to 2.
      expect(read.operations).toContainEqual(
        expect.objectContaining({
          name: 'feeds_allTodosPagesQuery',
          bound: {
            steps: [
              {
                path: [expect.stringMatching(/^todoPages_/), 'edges'],
                field: 'edges',
                label: 'todoPages(after: $after, first: 2).edges',
                limit: 2,
                by: 'argument',
              },
            ],
            atMost: 2,
          },
        }),
      );
      // A subscription's event under no list.
      expect(read.operations).toContainEqual(expect.not.objectContaining({ bound: expect.anything() }));
      expect(JSON.parse(JSON.stringify(read))).toEqual(read);
      expect(readsIn(compiler, item, 0, 1e9, { operations: true }).every((each) => each.operations!.length > 0)).toBe(
        true,
      );
    });

    it('gives every read in a range, in source order', () => {
      const text = compiler.analyze(item)!.sourceText;
      const reads = readsIn(compiler, item, 0, text.length);
      expect(reads.length).toBeGreaterThan(5);
      expect(reads.map((read) => read.at)).toEqual(reads.map((read) => read.at).sort((a, b) => a - b));
      expect(reads.map((read) => read.text)).toEqual(
        expect.arrayContaining(['user.name', 'todo.text', 'todo.author.id']),
      );
      // A range holds the reads that start in it.
      const start = offsetOf(item, 'user.name');
      expect(readsIn(compiler, item, start, start + 'user.name'.length).map((read) => read.text)).toEqual([
        'user.name',
      ]);
    });

    it('says in a hover the field, where it lands, and each operation that fetches it with how many objects', () => {
      const at = offsetOf(item, 'avatar({ size: 24 })');
      expect(hoverAt(compiler, item, at)).toEqual({
        start: offsetOf(item, 'user.avatar'),
        end: offsetOf(item, 'avatar({ size: 24 })', 'avatar({ size: 24 })'.length),
        fields: ['User.avatar'],
        landsIn: { kind: 'fragment', name: 'TodoItem_Avatar_user' },
        operations: [
          // A subscription's event: under no list.
          { name: 'LatestTodo_todoAddedSubscription', kind: 'subscription' },
          { name: 'TodoListQuery', kind: 'query', limits: 'up to $limit todos' },
          // A connection's list, named with its object.
          { name: 'feeds_allTodosPagesQuery', kind: 'query', limits: 'up to 2 todoPages.edges' },
        ],
        markdown:
          '**User.avatar** · in fragment `TodoItem_Avatar_user`\n\n' +
          '- `LatestTodo_todoAddedSubscription` (subscription)\n' +
          '- `TodoListQuery` · up to $limit todos\n' +
          '- `feeds_allTodosPagesQuery` · up to 2 todoPages.edges',
      });
      // Nothing read: nothing to say (an editor shows its own hover).
      expect(hoverAt(compiler, item, 0)).toBeUndefined();
    });
  });

  describe('reads an editor asks about in the fixtures', () => {
    it(
      'says the argument a read is computed for, what an untraced read would select, and what a hover says of them',
      async () => {
        const own = await compilerOf(app);
        const hooks = join(app, 'src', 'actionHooks.ts');
        expect(readAt(own, hooks, offsetOf(hooks, 'todo.id', 5))).toMatchObject({
          text: 'todo.id',
          argumentOf: {
            argument: 'id',
            root: { kind: 'operation', name: 'actionHooks_useRemoveTodo_deleteTodoMutation' },
            text: "todo.done ? todo.id : ''",
          },
        });
        // A read behind a guard: when its operation fetches it, as `why --brief` and `print --fields` say it.
        const conditions = join(app, 'src', 'conditions.tsx');
        const guarded = readAt(own, conditions, offsetOf(conditions, 'todo.author?.name', 'todo.author?.'.length), {
          operations: true,
        })!;
        expect(guarded.text).toBe('todo.author?.name');
        expect(guarded.operations).toEqual([
          expect.objectContaining({
            name: 'conditions_ConditionalQuery',
            via: [],
            path: ['todos_63f06fd0', 'author', 'name'],
            when: '($showAuthor) or ($details)',
          }),
        ]);
        expect(readAt(own, conditions, offsetOf(conditions, 'todo.text', 5), { operations: true })!.operations).toEqual(
          [expect.not.objectContaining({ when: expect.anything() })],
        );
        // A hover: when it is fetched, and under which lists.
        expect(
          hoverAt(own, conditions, offsetOf(conditions, 'todo.author?.name', 'todo.author?.'.length)),
        ).toMatchObject({
          fields: ['User.name'],
          landsIn: { kind: 'operation', name: 'conditions_ConditionalQuery' },
          operations: [
            {
              name: 'conditions_ConditionalQuery',
              kind: 'query',
              when: '($showAuthor) or ($details)',
              limits: 'up to 3 todos',
            },
          ],
          markdown:
            '**User.name** · in operation `conditions_ConditionalQuery`\n\n- `conditions_ConditionalQuery` · when `($showAuthor) or ($details)` · up to 3 todos',
        });
        // Two numbered lists multiply; a list without a limit, or one a variable sets, says so; past six, a count and the
        // `why` of the read, which lists every one.
        const argItem = join(app, 'src', 'ArgItem.tsx');
        const commentsAt = offsetOf(argItem, 'comments({ first: comments })');
        const comments = hoverAt(own, argItem, commentsAt)!;
        expect(comments.operations.slice(0, 3)).toEqual([
          { name: 'ArgListQuery', kind: 'query', limits: 'up to 5 todos · up to 5 comments each · at most 25' },
          { name: 'ArgList_ArgRowsQuery', kind: 'query', limits: 'unbounded todos · up to 3 comments each' },
          { name: 'ArgList_ArgPageQuery', kind: 'query', limits: 'up to 10 todos · up to $first comments each' },
        ]);
        expect(comments.operations).toHaveLength(7);
        const above = readFileSync(argItem, 'utf8').slice(0, commentsAt);
        const [line, column] = [above.split('\n').length, commentsAt - above.lastIndexOf('\n')];
        expect(comments.markdown.split('\n').at(-1)).toBe(
          `- and 1 more: \`tactiql why src/ArgItem.tsx:${line}:${column}\` lists them all`,
        );
        expect(
          [...new Set(why(own, argItem, line, column)!.operations.map((inclusion) => inclusion.operation.name))].sort(),
        ).toEqual(comments.operations.map((operation) => operation.name).sort());
        // A read the compiler does not follow: the error's code and first sentence, no operations.
        const binding = join(app, 'src', 'bindingErrors.tsx');
        expect(hoverAt(own, binding, offsetOf(binding, 'todo?.text', 6))).toMatchObject({
          fields: ['Todo.text'],
          operations: [],
          error: {
            code: 'TACTIQL1001',
            message:
              'Cannot tell where "todo" comes from: "todo" is assigned at line 8 in a way the compiler cannot follow; assign it with "todo = value" instead.',
          },
          markdown: expect.stringMatching(
            /^\*\*Todo\.text\*\*\n\nNot fetched: TACTIQL1001 Cannot tell where "todo" comes from/,
          ),
        });
        // A read only `why` finds, of a value typed structurally that callers hand schema data to (`user: { name: string }`),
        // and a property of an ordinary object the schema also has: asked for what is known (no whole check held yet), no
        // hover (the editor's own) until a hover in full has found the read, then that hover.
        const sinks = join(app, 'src', 'sinks.tsx');
        const structural = offsetOf(sinks, 'user.name', 'user.'.length);
        expect(own.checkedWhole()).toBeUndefined();
        expect(hoverAt(own, sinks, structural, { operations: 'known' })).toBeUndefined();
        const full = hoverAt(own, sinks, structural)!;
        expect(full).toMatchObject({
          fields: ['User.name'],
          operations: [{ name: 'sinks_StructuralQuery', kind: 'query' }],
        });
        expect(hoverAt(own, sinks, structural, { operations: 'known' })).toBe(full);
        expect(
          hoverAt(own, sinks, offsetOf(sinks, 'value.who?.id', 'value.who?.'.length), { operations: 'known' }),
        ).toBeUndefined();
        expect(hoverAt(own, sinks, offsetOf(sinks, 'extra: 1'), { operations: 'known' })).toBeUndefined();
        const passed = join(app, 'src', 'ambient', 'passed', 'passed.tsx');
        const sizes = offsetOf(passed, 'SIZES.avatar', 'SIZES.'.length);
        expect(hoverAt(own, passed, sizes, { operations: 'known' })).toBeUndefined();
        // Of a value typed with part of a schema type, whose property the generated module declares: its module cannot
        // tell whether it is schema data, so the hover says only which types have the field and that the rest is not
        // computed yet, over the read; of more than three types, the first three and a count.
        const picked = join(app, 'src', 'pickedHover.ts');
        const PICKED =
          "import type { Todo, User } from './graphql';\nexport function named(u: Pick<User, 'name'>) { return u.name; }\nexport function keyed(t: Omit<Todo, 'text'>) { return t.id; }\n";
        own.update({ overlay: { [picked]: PICKED }, created: [picked] });
        expect(hoverAt(own, picked, PICKED.indexOf('u.name') + 'u.'.length, { operations: 'known' })).toEqual({
          start: PICKED.indexOf('u.name'),
          end: PICKED.indexOf('u.name') + 'u.name'.length,
          fields: [],
          operations: [],
          pending: true,
          markdown: '`name` is a field of `Board` and `User`. Whether this value is schema data is not computed yet.',
        });
        expect(hoverAt(own, picked, PICKED.indexOf('t.id') + 't.'.length, { operations: 'known' })?.markdown).toBe(
          '`id` is a field of `Comment`, `Node`, `Todo` and 1 more. Whether this value is schema data is not computed yet.',
        );
        own.update({ restored: [picked], deleted: [picked] });
        // After a whole check, no hover of the ordinary object.
        own.check();
        expect(hoverAt(own, passed, sizes, { operations: 'known' })).toBeUndefined();
        const sound = await Compiler.create(
          resolveConfig({ root: soundness, schema: 'schema.graphql', backend, keyFields: false }),
        );
        const counted = countRequests(sound);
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
          withinMeasure('readsSoundness', counted);
        } finally {
          sound.close();
        }
      },
      compileLimit(MEASURES.readsSoundness.cpu),
    );
  });

  describe('every read of a field', () => {
    it(
      'lists the reads of a field with their operations, on the types it is asked about, and says which field is meant when there is none',
      async () => {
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
          expect([...new Set(fieldReads(compiler, 'Node.id').map((read) => read.on))].sort()).toEqual([
            'Comment',
            'Todo',
            'User',
          ]);
          expect(fieldReads(compiler, 'Todo.id').every((read) => read.on === 'Todo' || read.on === 'Node')).toBe(true);
          // Each read with its own arguments.
          const avatars = fieldReads(compiler, 'User.avatar');
          expect(avatars.length).toBeGreaterThan(0);
          expect(
            avatars.every(
              (read) =>
                read.arguments.join() === 'size' &&
                read.operations.every((operation) => operation.sent?.[0]?.startsWith('size: ')),
            ),
          ).toBe(true);
          expect(() => fieldReads(compiler, 'Todo.texts')).toThrow(UnknownCoordinate);
          expect(() => fieldReads(compiler, 'Todo.texts')).toThrow(
            'Todo has no field "texts". Did you mean "Todo.text"?',
          );
          expect(() => fieldReads(compiler, 'Todoo.text')).toThrow(
            'The schema has no object or interface type "Todoo". Did you mean "Todo.text"?',
          );
          // One rule decides what is near (nearest-names.ts): `feild` is near no field of Todo.
          expect(() => fieldReads(compiler, 'Todo.feild')).toThrow(/^Todo has no field "feild"\.$/);
          expect([...compiler.textReads().unattributed.keys()], 'read with no frame').toEqual([]);

          // Built once per snapshot: an edit is in the next answer.
          const details = join(root, 'src', 'TodoDetails.tsx');
          const before = readFileSync(details, 'utf8');
          compiler.update({ overlay: { [details]: before.replace('<h3>{todo.text}</h3>', '<h3>{todo.id}</h3>') } });
          expect(fieldReads(compiler, 'Todo.text').filter((read) => read.file === details).length).toBe(
            texts.filter((read) => read.file === details).length - 1,
          );
        } finally {
          compiler.close();
        }
      },
      compileLimit(8),
    );
  });

  describe('a hover, asked on every pointer rest', () => {
    // A compiler of its own: it counts what a whole check asks, and the shared one has checked already.
    it(
      'costs what readAt costs: every read of todos after a whole check, without checking again',
      async () => {
        const own = await Compiler.create({ ...(await loadConfig(todos)), backend });
        const counted = countRequests(own);
        const made = () => [...counted.values()].reduce((sum, count) => sum + count, 0);
        try {
          own.check();
          const check = made();
          let hovered = 0;
          for (const file of own.sourceFiles()) {
            const analysis = own.analyze(file);
            if (!analysis || analysis.file !== file) continue;
            for (const read of readsIn(own, file, 0, analysis.sourceText.length))
              if (hoverAt(own, file, read.at)) hovered++;
          }
          expect(hovered).toBeGreaterThan(100);
          // Measured: 193 requests for 121 hovers after a check of 3942, on both backends. A second whole check would
          // ask about as many as the first.
          expect(made() - check, `${hovered} hovers after a check of ${check} requests`).toBeLessThan(check / 10);
        } finally {
          own.close();
        }
      },
      compileLimit(8),
    );
  });

  describe('the lists a read is under in each operation', () => {
    it.each([
      ['the fixture app', app],
      ['todos', todos],
    ] as const)(
      "are the snapshot's per item of, over %s",
      async (_, root) => {
        const counts = boundsAsSnapshot(await compilerOf(root));
        // Some reads under lists that all have a number, some under none.
        expect(counts.products).toBeGreaterThan(0);
        expect(counts.bounded).toBeLessThan(counts.compared);
      },
      compileLimit(40),
    );
  });

  describe('the reads an editor finds are the reasons print --fields gives', () => {
    it(
      'over the fixture app',
      async () => {
        expect(sameAsFields(await compilerOf(app)).readRows).toBeGreaterThan(100);
      },
      compileLimit(40),
    );

    it.each(readdirSync(examples).filter((name) => readdirSync(join(examples, name)).includes('tactiql.config.ts')))(
      'over %s',
      async (name) => {
        // The todos example is the one the questions above asked.
        const shared = name === 'todos';
        const compiler = shared
          ? await compilerOf(todos)
          : await Compiler.create({ ...(await loadConfig(join(examples, name))), backend });
        try {
          expect(sameAsFields(compiler).readRows).toBeGreaterThan(0);
        } finally {
          if (!shared) compiler.close();
        }
      },
      compileLimit(15),
    );
  });
});
