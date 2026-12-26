import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSchema, type GraphQLObjectType } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createElement,
  documentsOf,
  judge,
  pathKey,
  ProgramLoader,
  Recorder,
  render,
  selects,
  type Marked,
  type Read,
  type Said,
  type Verdict,
} from './oracleRecorder.ts';

// The second oracle can fail: a read the documents do not select is `unselected`, an error elsewhere does not excuse it,
// and only an error on the read or on the value's way does. The oracle matrix relies on each of these.
const here = dirname(fileURLToPath(import.meta.url));
const schema = buildSchema(readFileSync(join(here, 'fixtures', 'soundness', 'schema.graphql'), 'utf8'));
const root = join(here, '.scratch', `oracle-recorder-${process.pid}`);

/** A mark on the `nth` (from 0) occurrence of `expression` in `source`, as a diagnostic gives it. */
function mark(file: string, source: string, expression: string, nth = 0): Marked & { file: string } {
  let start = -1;
  for (let at = 0; at <= nth; at++) start = source.indexOf(expression, start + 1);
  if (start < 0) throw new Error(`no ${expression} in the program`);
  return { file, start, end: start + expression.length };
}

function said(marked: Marked & { file: string }, source: string): Said {
  const at = (offset: number) => {
    const before = source.slice(0, offset).split('\n');
    return { line: before.length, column: before.at(-1)!.length + 1 };
  };
  const start = at(marked.start);
  const end = at(marked.end);
  return {
    code: 'TACTIQL1001',
    file: marked.file,
    line: start.line,
    column: start.column,
    endLine: end.line,
    endColumn: end.column,
  };
}

/** Runs `Cell` of the program for each flag, and judges every read against `documents` and the marks. */
async function verdicts(
  name: string,
  source: string,
  documents: string[],
  marks: (file: string) => (Marked & { file: string })[] = () => [],
) {
  const file = join(root, 'src', name);
  writeFileSync(file, source);
  const marked = marks(file);
  const parsed = documentsOf(documents);
  const out = new Map<string, Set<Verdict>>();
  for (const flag of [true, false]) {
    const recorder = new Recorder(schema, 0);
    const loader = new ProgramLoader(
      () => recorder.api(),
      () => recorder.elements,
      (at) => marked.filter((one) => one.file === at),
    );
    const { Cell } = loader.load(file) as { Cell: (...args: unknown[]) => unknown };
    if (name.endsWith('.tsx')) await render(createElement(Cell as never, { flag } as never));
    else await Cell(flag);
    for (const read of recorder.reads) {
      const key = pathKey(read) + (read.whole ? ' (whole)' : '');
      if (!out.has(key)) out.set(key, new Set());
      out.get(key)!.add(
        judge(
          read,
          selects(schema, parsed, read),
          marked.map((one) => said(one, source)),
          recorder.elements,
        ),
      );
    }
  }
  return Object.fromEntries([...out].map(([key, set]) => [key, [...set].sort().join('|')]));
}

describe('the second oracle', () => {
  beforeAll(() => {
    rmSync(root, { recursive: true, force: true });
    mkdirSync(join(root, 'src'), { recursive: true });
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('fails a read the documents do not select, on either branch', async () => {
    const source = `import { startQuery } from './graphql';
export function Cell(flag: boolean) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return flag ? todo.text : String(todo.done);
}
`;
    expect(await verdicts('branch.ts', source, ['query Q { todos(limit: 1) { text } }'])).toEqual({
      'query/Query.todos': 'selected',
      'query/Query.todos/Todo.text': 'selected',
      'query/Query.todos/Todo.done': 'unselected',
    });
  });

  it('does not excuse a read for an error that is not on its way', async () => {
    const source = `import { startQuery } from './graphql';
export function Cell(flag: boolean) {
  const viewer = startQuery().viewer;
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return [viewer?.name, todo.done];
}
`;
    const file = join(root, 'src', 'elsewhere.ts');
    expect(
      await verdicts('elsewhere.ts', source, ['query Q { todos(limit: 1) { text } }'], () => [
        mark(file, source, 'startQuery().viewer'),
      ]),
    ).toEqual({
      // Read inside the marked expression, then by way of it.
      'query/Query.viewer': 'tight',
      'query/Query.viewer/User.name': 'passed',
      'query/Query.todos': 'selected',
      'query/Query.todos/Todo.done': 'unselected',
    });
  });

  it('excuses a read of a value that passed the error, also after the call that returned it', async () => {
    const source = `import { startQuery, type Todo } from './graphql';
const keep = (value: Todo) => value;
function kept(todo: Todo) {
  return keep(todo);
}
export function Cell() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const v = kept(todo);
  return [v.text, todo.done];
}
`;
    const file = join(root, 'src', 'helper.ts');
    expect(
      await verdicts('helper.ts', source, ['query Q { todos(limit: 1) { __typename } }'], () => [
        mark(file, source, 'keep(todo)'),
      ]),
    ).toEqual({
      'query/Query.todos': 'selected',
      'query/Query.todos/Todo.text': 'passed',
      // The same todo, read without passing the error.
      'query/Query.todos/Todo.done': 'unselected',
    });
  });

  it('excuses what a component reads when its tag has the error, and records the key a part asks again by', async () => {
    const source = `import { startQuery, type Todo } from './graphql';
const A = ({ todo }: { todo: Todo }) => <span>{todo.text}</span>;
const B = ({ todo }: { todo: Todo }) => <span>{startQuery(todo).done ? 'y' : 'n'}</span>;
export function Cell({ flag }: { flag: boolean }) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const Read = [A, B][flag ? 0 : 1]!;
  return <Read todo={todo} />;
}
`;
    const file = join(root, 'src', 'tag.tsx');
    expect(
      await verdicts(
        'tag.tsx',
        source,
        ['query Q { todos(limit: 1) { __typename } }', 'query R { node(id: "1") { ... on Todo { done } } }'],
        () => [mark(file, source, 'Read', 1)],
      ),
    ).toEqual({
      'query/Query.todos': 'selected',
      'query/Query.todos/Todo.text': 'passed',
      'query/Query.todos/Todo.id': 'passed',
      'again:Todo/Todo.done': 'selected',
    });
  });

  it('gives lists of two, a value of its own to each scalar, and a spread as a copy that reads every field when enumerated', async () => {
    const source = `import { startQuery } from './graphql';
export function Cell() {
  const [first, second] = startQuery().todos({ limit: 2 });
  return [first!.text !== second!.text, first!.id !== second!.id, { ...first!.author }];
}
`;
    const file = join(root, 'src', 'data.ts');
    writeFileSync(file, source);
    const recorder = new Recorder(schema, 0);
    const { Cell } = new ProgramLoader(
      () => recorder.api(),
      () => recorder.elements,
    ).load(file) as { Cell: () => unknown[] };
    const result = Cell();
    expect(result.slice(0, 2)).toEqual([true, true]);
    expect(recorder.reads.filter((read) => read.whole)).toEqual([]);
    Object.values(result[2] as object);
    const whole = recorder.reads.filter((read) => read.whole).map(pathKey);
    const user = schema.getType('User') as GraphQLObjectType;
    expect(whole).toEqual(Object.keys(user.getFields()).map((field) => `query/Query.todos/Todo.author/User.${field}`));
  });

  // The run's copies (oracleRecorder.ts, `copyOf`): what the copy is read for is read where it is read, with that stack;
  // the spread itself reads nothing; a field written over is the copy's own; enumerating the copy reads each field there.
  // [name, the copy, a statement before it, what that statement reads]
  const transforms: [string, string, string?, string[]?][] = [
    ['spread', '{ ...todo }'],
    ['spreadExtra', '{ ...todo, extra: 1 }'],
    ['spreadOverride', "{ ...todo, id: 'mine' }"],
    ['rest', 'rest', 'const { id: _id, ...rest } = todo;', ['query/Query.todos/Todo.id @7']],
    ['mapCopies', '[todo].map((t) => ({ ...t }))[0]!'],
    ['filterMap', '[todo].filter(Boolean).map((t) => ({ ...t, extra: 1 }))[0]!'],
    ['arraySpread', '[...[todo]][0]!'],
    ['assign', 'Object.assign({}, todo)'],
    ['clone', 'structuredClone(todo)'],
    ['copyOfCopy', '{ ...{ ...todo } }'],
  ];
  /** The reads of a run of `source`, each with the line of the program it was read on (`-` for none). */
  async function readsOf(name: string, source: string) {
    const file = join(root, 'src', name);
    writeFileSync(file, source);
    const recorder = new Recorder(schema, 0);
    const { Cell } = new ProgramLoader(
      () => recorder.api(),
      () => recorder.elements,
    ).load(file) as { Cell: (...args: unknown[]) => unknown };
    if (name.endsWith('.tsx')) await render(createElement(Cell as never, {} as never));
    else Cell();
    return recorder.reads.map(
      (read) => `${pathKey(read)}${read.whole ? ' (whole)' : ''} @${read.stack[0]?.line ?? '-'}`,
    );
  }

  it.each(transforms)(
    'records what the child reads of a copy (%s) where the child reads it, and nothing at the copy',
    async (name, copy, before = '', reads: string[] = []) => {
      const source = `import { startQuery, type Todo } from './graphql';
function Show({ todo }: { todo: Pick<Todo, 'text'> }) {
  return <span>{todo.text}</span>;
}
export function Cell() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  ${before}
  return <Show todo={${copy}} />;
}
`;
      expect(await readsOf(`copy-${name}.tsx`, source)).toEqual([
        'query/Query.todos @6',
        ...reads,
        'query/Query.todos/Todo.text @3',
      ]);
    },
  );

  it("stands for a response when told what the documents select: a field they leave out is missing, values are their address's, and the data can be frozen", () => {
    const parsed = documentsOf(['query Q { todos(limit: 1) { id text author { name } } }']);
    const selected = (at: string, path: Read['path']) =>
      selects(schema, parsed, { root: at, path, whole: false, stack: [], passed: false }) !== false;
    const first = (recorder: Recorder) =>
      (recorder.api().startQuery as () => Record<string, (args: object) => Record<string, unknown>[]>)().todos!({
        limit: 1,
      })[0]!;
    const strict = new Recorder(schema, 0, { selected, strict: true, stable: true });
    const todo = first(strict);
    // Missing as in a response, and its read recorded: the run's render can be judged and its reads too.
    expect(todo.done).toBeUndefined();
    expect(strict.reads.some((read) => pathKey(read) === 'query/Query.todos/Todo.done')).toBe(true);
    expect(Object.keys(todo).sort()).toEqual(['__typename', 'author', 'id', 'text']);
    // The same value at the same address in every run, with every field there or not.
    const full = first(new Recorder(schema, 0, { selected, stable: true }));
    expect(full.text).toBe(todo.text);
    expect(full.done).not.toBeUndefined();
    // Frozen by a package (recharts' store): what is listed keeps its value, nothing is read by the freezing.
    const reads = strict.reads.length;
    Object.freeze(todo);
    expect(Object.isFrozen(todo)).toBe(true);
    expect(strict.reads.length).toBe(reads);
    expect(todo.text).toBe(full.text);
    // Without options, as before: each scalar a value of its own, every field there.
    const plain = first(new Recorder(schema, 0));
    expect(Object.keys(plain)).toContain('done');
  });

  it('records the fields of a copy given as spread props where the component reads them', async () => {
    const source = `import { startQuery, type Todo } from './graphql';
function Show(props: Pick<Todo, 'text'>) {
  return <span>{props.text}</span>;
}
export function Cell() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return [<Show {...todo} />, <Show {...{ ...todo, extra: 1 }} />];
}
`;
    expect(await readsOf('copy-props.tsx', source)).toEqual([
      'query/Query.todos @6',
      'query/Query.todos/Todo.text @3',
      'query/Query.todos/Todo.text @3',
    ]);
  });

  it('reads no field of the data for a field the copy writes over', async () => {
    const source = `import { startQuery } from './graphql';
export function Cell() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const copy = { ...todo, text: 'draft' };
  return [copy.text, copy.done];
}
`;
    expect(await readsOf('copy-override.ts', source)).toEqual([
      'query/Query.todos @3',
      'query/Query.todos/Todo.done @5',
    ]);
  });

  it.each([
    ['Object.keys', 'Object.keys(copy).map((key) => (copy as Record<string, unknown>)[key])'],
    [
      'for…in',
      'const out: unknown[] = []; for (const key in copy) out.push((copy as Record<string, unknown>)[key]); return out;',
    ],
    ['Object.entries', 'Object.entries(copy)'],
    ['a spread into a plain object, enumerated', 'Object.values({ ...copy })'],
  ])('records enumerating a copy (%s) as a whole read of each field it lists, there', async (name, use) => {
    const source = `import { startQuery } from './graphql';
export function Cell() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const copy = { ...todo, text: 'draft' };
  ${use.includes('return') ? use : `return ${use};`}
}
`;
    const reads = await readsOf(`copy-listed-${name.replace(/\W+/g, '-')}.ts`, source);
    const fields = Object.keys((schema.getType('Todo') as GraphQLObjectType).getFields()).filter(
      (field) => field !== 'text',
    );
    // (Only the copy's own level: what the data holds is read as enumerating the data reads it.)
    expect(reads.filter((read) => /^query\/Query\.todos\/Todo\.\w+ \(whole\)/.test(read)).sort()).toEqual(
      fields.map((field) => `query/Query.todos/Todo.${field} (whole) @5`).sort(),
    );
  });
});
