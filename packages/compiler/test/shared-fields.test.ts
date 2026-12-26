import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BuildSession, Compiler, resolveConfig } from '../src/index.ts';
import { lookUntil } from '../../../vitest.shared.ts';

const fixture = fileURLToPath(new URL('./fixtures/app/', import.meta.url));

/** What a tool with one place for its results sends: the modules it did not ask for since the save. */
const unheld = (modules: ReadonlyMap<string, ReadonlySet<string>>) =>
  [...modules].flatMap(([id, holders]) => (holders.has('') ? [] : [id]));

describe.each(['typescript', 'tsrs'] as const)('incremental shared fields on %s', (backend) => {
  let root: string;
  let session: BuildSession;
  const path = (name: string) => join(root, 'src', name);
  const write = (name: string, text: string) => {
    mkdirSync(dirname(path(name)), { recursive: true });
    writeFileSync(path(name), text);
  };
  const transform = (name: string) => session.transform(path(name), readFileSync(path(name), 'utf8'))!;
  const changed = (name: string, event: 'update' | 'create' | 'delete' = 'update') =>
    session.changed([{ file: path(name), event }]);
  /**
   * `graphcache`: a project on Graphcache, where a mutation's result carries what any query or
   * fragment reads of its types. With urql's document cache it carries only what spares a query
   * a request (a query that holds the object by its key and reads the field).
   */
  const start = async (files: Record<string, string>, graphcache = false, snapshot = false) => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-shared-fields-')));
    mkdirSync(path(''));
    for (const file of ['schema.graphql', 'tsconfig.json']) copyFileSync(join(fixture, file), join(root, file));
    copyFileSync(join(fixture, 'src/runtime.d.ts'), path('runtime.d.ts'));
    for (const [file, text] of Object.entries(files)) write(file, text);
    write(
      'write.ts',
      "import { startMutation } from './graphql'; export function Write() { const m = startMutation(); const add = async () => { const todo = await m.addTodo({ text: 'new' }); return todo.id; }; return add; }",
    );
    session = new BuildSession({
      config: { root, schema: 'schema.graphql', backend, graphcache, mutationResults: 'shared', snapshot },
    });
    await session.start(root, { serve: true, production: false });
  };
  afterEach(() => {
    session?.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });
  const reader = (field: string) =>
    `import type { Todo } from './graphql'; export function read(todo: Todo) { return todo.${field}; }`;

  it('follows the functions of an exported Map again once no module loads its module with import()', async () => {
    const loaded = "export async function load() { const m = await import('./defs'); return m.limit; }";
    await start(
      {
        'defs.ts':
          "import type { Todo } from './graphql'; export const limit = 3; export const handlers = new Map<string, (todo: Todo) => Todo>([['a', (todo) => todo]]);",
        'reader.ts':
          "import type { Todo } from './graphql'; import { handlers } from './defs'; export function read(todo: Todo) { return handlers.get('a')!(todo).tags; }",
        'other.ts': loaded,
      },
      true,
    );
    const selects = () => /\btags\b/.test(transform('write.ts').operations[0]!.document);
    expect(selects()).toBe(false);
    write('other.ts', 'export async function load() { return 1; }');
    changed('other.ts');
    expect(transform('reader.ts').errors).toEqual([]);
    expect(selects()).toBe(true);
    write('other.ts', loaded);
    changed('other.ts');
    expect(transform('reader.ts').errors).not.toEqual([]);
    expect(selects()).toBe(false);
  });

  it('updates independent mutations on the first and last read, without analysing unrelated features on each edit', async () => {
    await start(
      {
        'a.ts': reader('text'),
        'b.ts': reader('text'),
        'unrelated.ts': 'export const limit = 3;',
        'app.test.ts':
          "import { startQuery } from './graphql'; export function fixture() { return startQuery().viewer?.name; }",
        'feed.ts':
          "import { startSubscription } from './graphql'; export function Feed() { const s = startSubscription(); return s.todoAdded({})?.id; }",
        'app.ts':
          "export { read as left } from './a'; export { read as right } from './b'; export { limit } from './unrelated';",
      },
      true,
    );
    transform('app.test.ts');
    const first = transform('write.ts');
    const feed = transform('feed.ts');
    expect(first.errors).toEqual([]);
    expect(feed.errors).toEqual([]);
    expect(first.operations[0]!.document).toMatch(/^\s*text\s*$/m);
    const analyze = vi.spyOn(session.compiler!, 'analyze');
    write('a.ts', reader('done'));
    const later = new Date(Date.now() + 10_000);
    utimesSync(path('a.ts'), later, later);
    expect(session.rebuild()).toEqual(expect.arrayContaining([path('write.ts'), path('feed.ts')]));
    expect(transform('feed.ts').operations[0]!.document).toMatch(/\bdone\b/);
    const next = transform('write.ts').operations[0]!;
    expect(next.document).toMatch(/\bdone\b/);
    expect(next.id).not.toBe(first.operations[0]!.id);
    expect(analyze.mock.calls.flat()).not.toContain(path('unrelated.ts'));

    write('b.ts', reader('done'));
    expect(changed('b.ts')).toContain(path('write.ts'));
    expect(transform('write.ts').operations[0]!.document).not.toMatch(/^\s*text\s*$/m);
    unlinkSync(path('b.ts'));
    expect(changed('b.ts', 'delete')).not.toContain(path('write.ts'));
    write('c.ts', reader('tags'));
    expect(changed('c.ts', 'create')).toContain(path('write.ts'));
    expect(transform('write.ts').operations[0]!.document).toMatch(/\btags\b/);
  });

  it('with the document cache: carries what a query holding the todo by its id reads, as that query changes, without analysing unrelated modules', async () => {
    const detail = (field: string) =>
      `import { startQuery } from './graphql'; export function Detail() { return startQuery().todo({ id: 'one' })?.${field}; }`;
    await start({
      'detail.ts': detail('text'),
      'unrelated.ts': 'export const limit = 3;',
      'app.ts': "export { Detail } from './detail'; export { limit } from './unrelated';",
    });
    const first = transform('write.ts');
    expect(first.errors).toEqual([]);
    expect(first.operations[0]!.document).toMatch(/^\s*text\s*$/m);
    const analyze = vi.spyOn(session.compiler!, 'analyze');
    write('detail.ts', detail('done'));
    expect(changed('detail.ts')).toContain(path('write.ts'));
    const next = transform('write.ts').operations[0]!;
    expect(next.document).toMatch(/\bdone\b/);
    expect(next.document).not.toMatch(/^\s*text\s*$/m);
    expect(next.id).not.toBe(first.operations[0]!.id);
    expect(analyze.mock.calls.flat()).not.toContain(path('unrelated.ts'));
    // A screen that reads a list of todos asks again after the mutation all the same: the result carries nothing for it.
    write(
      'list.ts',
      "import { startQuery } from './graphql'; export function List() { return startQuery().todos({ limit: 3 }).map((todo) => todo.tags); }",
    );
    changed('list.ts', 'create');
    expect(transform('write.ts').operations[0]!.document).not.toMatch(/\btags\b/);
  });

  it("with a follow-up (a dev server's), answers a save without the index of reads and sends the modules whose selection changed after, as a cold start compiles them", async () => {
    const feed =
      "import { startSubscription } from './graphql'; export function Feed() { const s = startSubscription(); return s.todoAdded({})?.id; }";
    await start({
      'a.ts': reader('text'),
      'b.ts': reader('text'),
      'feed.ts': feed,
      'app.ts': "export { read as left } from './a'; export { read as right } from './b';",
    });
    const sent: string[][] = [];
    session.followUp = (modules) => sent.push(unheld(modules));
    transform('write.ts');
    expect(transform('feed.ts').operations[0]!.document).toMatch(/^\s*text\s*$/m);
    const analyze = vi.spyOn(session.compiler!, 'analyze');
    /** Saves `a.ts` reading `field`: what the save answers, what it analysed, and what came after, once it came. */
    const save = async (field: string) => {
      sent.length = 0;
      analyze.mockClear();
      write('a.ts', reader(field));
      const answered = changed('a.ts');
      const analysed = analyze.mock.calls.flat();
      await lookUntil(
        () => session.behindPending,
        (pending) => !pending,
        { timeout: 30_000, every: 5 },
      );
      return { answered, analysed, sent: sent.flat().sort() };
    };
    const cold = async () => {
      const fresh = new BuildSession({
        config: { root, schema: 'schema.graphql', backend, mutationResults: 'shared' },
      });
      await fresh.start(root, { serve: true, production: false });
      try {
        return ['feed.ts', 'write.ts'].map(
          (name) => fresh.transform(path(name), readFileSync(path(name), 'utf8'))!.code,
        );
      } finally {
        fresh.close();
      }
    };

    // The save asks nothing of the modules that re-export the one saved: the index does, after.
    const first = await save('done');
    expect(first.answered).toEqual([]);
    expect(first.analysed).not.toContain(path('app.ts'));
    // The mutation carries for no query holding a todo by its id (the document cache): compiled again, the same.
    expect(first.sent).toEqual([path('feed.ts')]);
    expect(analyze.mock.calls.flat()).toContain(path('app.ts'));
    expect(transform('feed.ts').operations[0]!.document).toMatch(/\bdone\b/);
    expect(['feed.ts', 'write.ts'].map((name) => transform(name).code)).toEqual(await cold());

    // Undone: done is read nowhere now.
    const second = await save('text');
    expect(second.sent).toEqual([path('feed.ts')]);
    expect(transform('feed.ts').operations[0]!.document).not.toMatch(/\bdone\b/);
    // A save that changes nothing any query reads: nothing is sent.
    const third = await save('text ');
    expect(third.sent).toEqual([]);

    // A module the tool compiles before the run gets to it is current: not sent again.
    write('a.ts', reader('tags'));
    sent.length = 0;
    changed('a.ts');
    expect(transform('feed.ts').operations[0]!.document).toMatch(/\btags\b/);
    await lookUntil(
      () => session.behindPending,
      (pending) => !pending,
      { timeout: 30_000, every: 5 },
    );
    expect(sent.flat()).toEqual([]);

    // A save while the run is under way, held by a request: the run begins again from it, and sends what it ends with.
    write('a.ts', reader('done'));
    sent.length = 0;
    changed('a.ts');
    const steps = session.behindSlices;
    // One step: the run's next comes after this turn.
    await new Promise((resolve) => setImmediate(resolve));
    expect(session.behindSlices).toBe(steps + 1);
    const release = session.hold();
    write('b.ts', reader('tags'));
    changed('b.ts');
    release();
    await lookUntil(
      () => session.behindPending,
      (pending) => !pending,
      { timeout: 30_000, every: 5 },
    );
    expect(transform('feed.ts').operations[0]!.document).toMatch(/\bdone\b/);
    expect(['feed.ts', 'write.ts'].map((name) => transform(name).code)).toEqual(await cold());
    expect(sent.flat()).toEqual([path('feed.ts')]);
  });

  it('with a follow-up, sends a module compiled in a run that the next save ends before it is done', async () => {
    const feed = (name: string) =>
      "import { startQuery, startSubscription } from './graphql'; import { read } from './label'; " +
      `export function ${name}() { const s = startSubscription(); return [s.todoAdded({})?.id, startQuery().todos({ limit: 3 }).map(read)]; }`;
    // The other reader reads both: a save of the label changes what the feeds ask, and nothing every query reads.
    await start({
      'label.ts': reader('text'),
      'both.ts': `${reader('text')} export const done = (todo: Todo) => todo.done;`,
      'one.ts': feed('One'),
      'two.ts': feed('Two'),
      'plain.ts': 'export const plain = 1;',
    });
    const sent: string[][] = [];
    session.followUp = (modules) => sent.push(unheld(modules));
    const feeds = [path('one.ts'), path('two.ts')];
    for (const name of ['one.ts', 'two.ts']) transform(name);
    const settled = () =>
      lookUntil(
        () => session.behindPending,
        (pending) => !pending,
        { timeout: 30_000, every: 5 },
      );
    write('label.ts', reader('done'));
    const before = session.behindSlices;
    changed('label.ts');
    await settled();
    const steps = session.behindSlices - before;
    expect(sent.flat().sort()).toEqual(feeds);
    for (const name of ['one.ts', 'two.ts']) transform(name);

    // The same again, held one step before the end: one of the two is compiled, and a save that has nothing to do with them comes.
    sent.length = 0;
    write('label.ts', reader('text'));
    const again = session.behindSlices;
    changed('label.ts');
    while (session.behindSlices < again + steps - 1) await new Promise((resolve) => setImmediate(resolve));
    const release = session.hold();
    expect(sent).toEqual([]);
    write('plain.ts', 'export const plain = 2;');
    const answered = changed('plain.ts');
    release();
    await settled();
    expect([...answered, ...sent.flat()].sort()).toEqual(feeds);
  });

  it('writes the snapshot where a request compiled again all a save left behind', async () => {
    await start({ 'a.ts': reader('text') }, false, true);
    session.followUp = () => {};
    transform('a.ts');
    transform('write.ts');
    write('a.ts', reader('done'));
    write('one.ts', reader('done'));
    write('two.ts', reader('done'));
    changed('a.ts');
    changed('one.ts', 'create');
    changed('two.ts', 'create');
    expect(session.behindModules()).toEqual([path('write.ts')]);
    let wrote: boolean | undefined;
    expect(session.scheduleSnapshot(0, (answer) => (wrote = answer))).toBe(true);
    const release = session.hold();
    // The modules compile to what they were: nothing is left to follow up on. The write's time comes meanwhile.
    transform('a.ts');
    transform('write.ts');
    expect(session.behindModules()).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    await lookUntil(
      () => wrote,
      (answer) => answer !== undefined,
      { timeout: 30_000, every: 5 },
    );
    expect(wrote).toBe(true);
  });

  it("a mutation whose result carries what every query reads links the project's queries one a step, after a save and in a check in steps", async () => {
    // Three queries of a todo by its id, reading what `pick` reads: a save of pick changes what each links to, and what
    // the mutation carries (the document cache carries what a query holding the todo by its key reads).
    const detail = (n: number) =>
      `import { startQuery } from './graphql'; import { pick } from './pick'; export function Detail${n}() { const todo = startQuery().todo({ id: 'one' }); return todo && pick(todo); }`;
    const pick = (field: string) =>
      `import type { Todo } from './graphql'; export function pick(todo: Todo) { return todo.${field}; }`;
    await start({
      'pick.ts': pick('text'),
      'd1.ts': detail(1),
      'd2.ts': detail(2),
      'd3.ts': detail(3),
      'add.ts':
        "import { startMutation } from './graphql'; export function Add() { const m = startMutation(); return async () => (await m.addTodo({ text: 'new' })).id; }",
    });
    const sent: string[][] = [];
    session.followUp = (modules) => sent.push(unheld(modules));
    expect(transform('write.ts').operations[0]!.document).toMatch(/^\s*text\s*$/m);
    /** Queries linked for the first time since the last change, counted as `count` runs. */
    let linked = 0;
    const counting = (compiler: Compiler) => {
      const inner = compiler as unknown as {
        links: Map<unknown, unknown>;
        linkOnce(operation: { operation: string }): unknown;
      };
      const linkOnce = inner.linkOnce;
      inner.linkOnce = function (this: typeof inner, operation) {
        if (operation.operation === 'query' && !this.links.has(operation)) linked++;
        return linkOnce.call(this, operation);
      };
    };
    counting(session.compiler!);
    const perStep: number[] = [];
    const steps = session as unknown as { behindSlice(): void };
    const behindSlice = steps.behindSlice;
    steps.behindSlice = function (this: BuildSession) {
      const before = linked;
      behindSlice.call(this);
      perStep.push(linked - before);
    };

    write('pick.ts', pick('done'));
    expect(changed('pick.ts')).toEqual([]);
    await lookUntil(
      () => session.behindPending,
      (pending) => !pending,
      { timeout: 30_000, every: 5 },
    );
    expect(sent.flat()).toEqual([path('write.ts')]);
    expect(perStep.reduce((sum, count) => sum + count, 0)).toBe(3);
    expect(Math.max(...perStep)).toBe(1);
    const fresh = new BuildSession({ config: { root, schema: 'schema.graphql', backend, mutationResults: 'shared' } });
    await fresh.start(root, { serve: true, production: false });
    try {
      const done = transform('write.ts').code;
      expect(done).toMatch(/\bdone\b/);
      expect(done).toBe(fresh.transform(path('write.ts'), readFileSync(path('write.ts'), 'utf8'))!.code);
    } finally {
      fresh.close();
    }

    // A check in steps (the snapshot's) of a cold start: no step links more than one query either.
    const cold = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', backend, mutationResults: 'shared' }),
    );
    try {
      counting(cold);
      const run = cold.checkSteps();
      let most = 0;
      for (let before = linked, step = run.next(); !step.done; before = linked, step = run.next())
        most = Math.max(most, linked - before);
      expect(most).toBe(1);
    } finally {
      cold.close();
    }
  });

  it('rechecks callers when a module starts implementing a member looked up by type', async () => {
    await start({
      'site.ts':
        "import { startQuery, type Todo } from './graphql'; interface Cell { render(t: Todo): unknown } " +
        'export function Site(cell: Cell) { const query = startQuery(); return query.todos({ limit: 1 }).map(t => cell.render(t)); }',
      'impl.ts': 'export const limit = 1;',
    });
    const compiler = session.compiler!;
    compiler.sharedFields('Todo');
    const analyze = vi.spyOn(compiler, 'analyze');
    write(
      'impl.ts',
      "import type { Todo } from './graphql'; export class CellImpl { render(todo: Todo) { return todo.done; } }",
    );
    compiler.update({ changed: [path('impl.ts')] });
    expect(compiler.sharedFields('Todo')).toContain('done');
    expect(analyze.mock.calls.flat()).toContain(path('site.ts'));
    const fresh = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', backend, mutationResults: 'shared' }),
    );
    try {
      expect(compiler.check().manifest).toEqual(fresh.check().manifest);
    } finally {
      fresh.close();
    }
  });

  it('watches a newly imported file outside the tsconfig roots that an unbundled query reads', async () => {
    await start({ 'reader.ts': reader('text') }, true);
    transform('write.ts');
    const external = join(root, 'key.ts');
    writeFileSync(external, "export type Key = 'done';");
    write(
      'reader.ts',
      "import type { Key } from '../key'; import type { Todo } from './graphql'; export function read(t: Todo, k: Key) { return t[k]; }",
    );
    expect(changed('reader.ts')).toContain(path('write.ts'));
    expect(transform('write.ts').operations[0]!.document).toMatch(/\bdone\b/);
    writeFileSync(external, "export type Key = 'tags';");
    const later = new Date(Date.now() + 10_000);
    utimesSync(external, later, later);
    expect(session.rebuild()).toContain(path('write.ts'));
    expect(transform('write.ts').operations[0]!.document).toMatch(/\btags\b/);
  });

  it('follows a type re-exported through two packages when its project source changes', async () => {
    await start({ 'key.ts': "export type Key = 'text';" });
    for (const [name, target] of [
      ['first', 'second'],
      ['second', '../../src/key'],
    ] as const) {
      const dir = join(root, 'node_modules', name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'index.d.ts'), `export type { Key } from '${target}';`);
    }
    write(
      'view.ts',
      "import type { Key } from 'first'; import type { Todo } from './graphql'; export function show(t: Todo, key: Key) { return t[key]; }",
    );
    const compiler = session.compiler!;
    compiler.update({ created: [path('view.ts')] });
    expect(compiler.sharedFields('Todo')).toEqual(['text']);
    write('key.ts', "export type Key = 'done';");
    compiler.update({ changed: [path('key.ts')] });
    expect(compiler.sharedFields('Todo')).toEqual(['done']);
  });

  it('matches a fresh manifest as callers start, switch and stop reading a hook through an alias', async () => {
    const hook = (name: string) =>
      `import { startQuery } from './graphql'; export function ${name}() { return startQuery().todo({ id: 'one' })!; }`;
    const caller = (field: string) =>
      `import { load } from './barrel'; export function screen() { return load().${field}; }`;
    await start({
      'first.ts': hook('useFirst'),
      'second.ts': hook('useSecond'),
      'barrel.ts': "export { useFirst as load } from './first';",
      'screen.ts': 'export const screen = 1;',
    });
    for (const id of session.compiler!.sourceFiles()) session.transform(id, readFileSync(id, 'utf8'));
    for (const [file, text] of [
      ['screen.ts', caller('done')],
      ['barrel.ts', "export { useSecond as load } from './second';"],
      ['screen.ts', caller('text')],
      ['screen.ts', 'export const screen = 1;'],
    ] as const) {
      write(file, text);
      for (const id of [path(file), ...changed(file)]) session.transform(id, readFileSync(id, 'utf8'));
      const fresh = await Compiler.create(
        resolveConfig({ root, schema: 'schema.graphql', backend, mutationResults: 'shared' }),
      );
      try {
        expect(session.compiler!.sharedFields('Todo')).toEqual(fresh.sharedFields('Todo'));
        expect(JSON.parse(session.manifest())).toEqual(fresh.check().manifest);
      } finally {
        fresh.close();
      }
    }
  });

  it('recomputes through re-exports, import replacement, overlays, and global declarations', async () => {
    await start({
      'a.ts': "export const key = 'text' as const;",
      'b.ts': "export const key = 'done' as const;",
      'barrel.ts': "export { key } from './a';",
      'view.ts':
        "import type { Todo } from './graphql'; import { key } from './barrel'; export function read(todo: Todo) { return todo[key]; }",
      'ambient.d.ts': "type Column = 'id';",
      'other.ts': "import type { Todo } from './graphql'; export function column(t: Todo, k: Column) { return t[k]; }",
    });
    const compiler = session.compiler!;
    expect(compiler.sharedFields('Todo')).toEqual(['id', 'text']);
    write('barrel.ts', "export { key } from './b';");
    compiler.update({ changed: [path('barrel.ts')] });
    compiler.update({ overlay: { [path('b.ts')]: "export const key = 'tags' as const;" } });
    expect(compiler.sharedFields('Todo')).toEqual(['id', 'tags']);
    write('b.ts', "export const key = 'done' as const;");
    write('ambient.d.ts', "type Column = 'text';");
    compiler.update({ changed: [path('b.ts'), path('ambient.d.ts')] });
    const fresh = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', backend, mutationResults: 'shared' }),
    );
    try {
      expect(compiler.sharedFields('Todo')).toEqual(['done', 'text']);
      expect(compiler.sharedFields('Todo')).toEqual(fresh.sharedFields('Todo'));
    } finally {
      fresh.close();
    }
  });
});
