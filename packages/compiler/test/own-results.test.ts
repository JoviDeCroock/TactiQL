/**
 * By default a mutation's document is made from its own call: no read on another screen changes
 * it, its persisted id or its line in the snapshot. A subscription's event still carries what other
 * screens show, since nothing asks them again after it. A call that says itself what is asked again
 * is told which fields of which queries its result leaves as they were.
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runtimeStub } from './projectRuntime.ts';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  Compiler,
  keptLines,
  mutationAsks,
  resolveConfig,
  type BackendName,
  type LinkedOperation,
} from '../src/index.ts';

const scratch = fileURLToPath(new URL('./.scratch', import.meta.url));
const sdl = `
type Query { todo(id: ID!): Todo todos: [Todo!]! page(after: String): Page! }
type Page { items: [Todo!]! next: String }
type Mutation { toggle(id: ID!): Todo! }
type Subscription { toggled: Todo! }
type Todo { id: ID! text: String! done: Boolean! comments(first: Int): [Comment!]! }
type Comment { id: ID! body: String! }
`;
const calls = `import { startMutation, startSubscription } from './graphql';
export function Plain({ id }: { id: string }) { const m = startMutation(); return () => m.toggle({ id }); }
export function Shown({ id }: { id: string }) { const m = startMutation(); return () => m.toggle({ id }, { optimistic: { id, done: true } }); }
export function Quiet({ id }: { id: string }) { const m = startMutation(); return () => m.toggle({ id }, { optimistic: { id, done: true }, refetch: false }); }
export function Live() { const event = startSubscription().toggled(); return event.data?.id ?? null; }
`;
const page = (reads: string) => `import { startQuery } from './graphql';
export function Page({ id }: { id: string }) { const todo = startQuery().todo({ id }); return todo ? ${reads} : null; }
export function List() { return startQuery().todos.map((todo) => todo.text).join(); }
`;

describe.each<BackendName>(['typescript', 'tsrs'])('results that select what their call reads, on %s', (backend) => {
  let root: string;
  let compiler: Compiler;
  const operations = () => {
    const { operations, diagnostics } = compiler.check();
    expect(diagnostics.filter((each) => each.severity === 'error').map((each) => each.message)).toEqual([]);
    return new Map(operations.map((operation) => [operation.name.replace(/^calls_/, ''), operation] as const));
  };
  const edit = (reads: string) => {
    writeFileSync(join(root, 'src/Page.tsx'), page(reads));
    compiler.update({ changed: [join(root, 'src/Page.tsx')] });
  };

  beforeAll(async () => {
    // Under packages/compiler, with the runtime's types beside it: a module with an error is no part of what a mutation carries.
    mkdirSync(scratch, { recursive: true });
    root = realpathSync(mkdtempSync(join(scratch, 'own-results-')));
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'schema.graphql'), sdl);
    writeFileSync(
      join(root, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'es2023',
          module: 'esnext',
          moduleResolution: 'bundler',
          jsx: 'preserve',
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          types: [],
        },
        include: ['src'],
      }),
    );
    copyFileSync(runtimeStub, join(root, 'src/runtime.d.ts'));
    writeFileSync(join(root, 'src/calls.tsx'), calls);
    writeFileSync(join(root, 'src/Page.tsx'), page('todo.text'));
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
  }, compileLimit(5));
  afterAll(() => {
    compiler?.close();
    rmSync(root, { recursive: true, force: true });
  });

  it(
    "keeps a mutation's document and id when another screen reads more, or less, of its object",
    () => {
      const mutations = () =>
        [...operations()]
          .filter(([, operation]) => operation.kind === 'mutation')
          .map(([name, { id, document }]) => [name, id, document]);
      const before = mutations();
      expect(before.map(([name]) => name)).toEqual([
        'Plain_toggleMutation',
        'Shown_toggleMutation',
        'Quiet_toggleMutation',
      ]);
      expect(before[0]![2]).not.toMatch(/text|done/);
      expect(before[1]![2]).toMatch(/done/);
      expect(before[1]![2]).not.toMatch(/text/);
      for (const reads of [
        'todo.text + todo.done',
        'todo.comments({ first: 20 }).map((c) => c.body).join()',
        'todo.id',
        'todo.text',
      ]) {
        edit(reads);
        expect(mutations(), reads).toEqual(before);
      }
    },
    compileLimit(3),
  );

  it(
    'says what the page does after it: asked again for the field the result does not have',
    () => {
      const all = operations();
      const queries = [...all.values()].filter((operation) => operation.kind === 'query');
      const rows = (name: string) =>
        compiler
          .afterMutation(all.get(name)!, queries)
          .rows.map((row) => `${row.query} ${row.outcome} ${row.why.map((why) => why.rule).join()}`);
      expect(rows('Plain_toggleMutation')).toEqual([
        'PageQuery asked reads Todo.text',
        'Page_ListQuery asked list of Todo',
      ]);
    },
    compileLimit(3),
  );

  it(
    'names what a call with refetch: false leaves as it was, beside what its result carries',
    () => {
      const kept = (name: string) => {
        const all = operations();
        const queries = [...all.values()].filter((operation) => operation.kind === 'query');
        const operation: LinkedOperation = all.get(name)!;
        return compiler.keptAfter(
          operation,
          queries,
          mutationAsks(operation, queries, [], compiler.afterMutation(operation, queries)),
        );
      };
      edit('todo.text + todo.done');
      expect(kept('Quiet_toggleMutation')).toEqual([
        { query: 'PageQuery', fields: ['Todo.text'] },
        { query: 'Page_ListQuery', fields: ['Todo.text'] },
      ]);
      expect(keptLines(kept('Quiet_toggleMutation')).slice(1)).toEqual([
        '#   PageQuery: Todo.text',
        '#   Page_ListQuery: Todo.text',
      ]);
      // Without its own refetch the cache's rule asks them: nothing is left as it was.
      expect(kept('Shown_toggleMutation')).toEqual([]);
      edit('todo.text');
    },
    compileLimit(3),
  );

  it(
    'carries what a list shows for the mutations its stableUnder covers, and for no other',
    () => {
      writeFileSync(join(root, 'src/Stable.tsx'), '');
      compiler.update({ created: [join(root, 'src/Stable.tsx')] });
      const list = (query: string, reads = 'todo.text') => {
        writeFileSync(join(root, 'src/Stable.tsx'), query.replace('READS', reads));
        compiler.update({ changed: [join(root, 'src/Stable.tsx')] });
        const all = operations();
        return ['Plain', 'Shown', 'Rename'].map(
          (name) => all.get(`${name}_toggleMutation`)!.document.match(/\b(text|done|author)\b/g) ?? [],
        );
      };
      writeFileSync(
        join(root, 'src/calls.tsx'),
        `${calls}export function Rename({ id }: { id: string }) { const m = startMutation(); return () => m.toggle({ id }, { optimistic: { id, text: 'x' } }); }\n`,
      );
      compiler.update({ changed: [join(root, 'src/calls.tsx')] });
      const none = [[], ['done'], ['text']];
      const query = (options: string) =>
        `import { startQuery } from './graphql';\nexport function Stable() { return startQuery(${options}).todos.map((todo) => READS).join(); }\n`;
      expect(list(query(''))).toEqual(none);
      // `done` moves nothing in the list: the call that changes only that carries its text, the one that writes text is asked again all the same.
      expect(list(query("{ stableUnder: ['done'] }"), 'todo.text + todo.done')).toEqual([
        [],
        ['done', 'text'],
        ['text'],
      ]);
      expect(list(query('{ }'), 'todo.text + todo.done')).toEqual(none);
      // A feed's own start, and a definition's, which another module starts.
      const feed = (options: string) =>
        `import { startPages } from './graphql';\nexport function Stable() { return startPages((query, after: string | null = null) => query.page({ after }), (page) => page.next, ${options}).pages.flatMap((page) => page.items.map((todo) => READS)).join(); }\n`;
      expect(list(feed('{}'))).toEqual(none);
      expect(list(feed("{ stableUnder: ['done'] }"))).toEqual([[], ['done', 'text'], ['text']]);
      writeFileSync(
        join(root, 'src/feeds.ts'),
        "import { definePages } from './graphql';\nexport const every = definePages((query, after: string | null = null) => query.page({ after }), (page) => page.next);\n",
      );
      compiler.update({ created: [join(root, 'src/feeds.ts')] });
      const start = (options: string) =>
        `import { startPages } from './graphql';\nimport { every } from './feeds';\nexport function Stable() { return startPages(every${options}).pages.flatMap((page) => page.items.map((todo) => READS)).join(); }\n`;
      expect(list(start(''))).toEqual(none);
      expect(list(start(", { stableUnder: ['done'] }"))).toEqual([[], ['done', 'text'], ['text']]);
      expect(list(start(", { stableUnder: ['text'] }"))).toEqual(none);
      expect(list(start(''))).toEqual(none);
      // As it was for the tests after this one.
      writeFileSync(join(root, 'src/calls.tsx'), calls);
      for (const file of ['src/feeds.ts', 'src/Stable.tsx']) rmSync(join(root, file));
      compiler.update({
        changed: [join(root, 'src/calls.tsx')],
        deleted: ['src/feeds.ts', 'src/Stable.tsx'].map((file) => join(root, file)),
      });
    },
    compileLimit(5),
  );

  it(
    'compiles a module with a mutation without analyzing the modules that show its objects',
    async () => {
      const analyzed = async (stable: string) => {
        writeFileSync(join(root, 'src/Page.tsx'), page('todo.text'));
        writeFileSync(
          join(root, 'src/calls.tsx'),
          "import { startMutation } from './graphql';\nexport function Toggle({ id }: { id: string }) { const m = startMutation(); return <button onClick={() => void m.toggle({ id }, { optimistic: { id, done: true } })}>x</button>; }\n",
        );
        writeFileSync(join(root, 'src/Stable.tsx'), stable);
        const alone = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
        try {
          alone.transform(join(root, 'src/calls.tsx'));
          return [...(alone as unknown as { analyses: Map<string, unknown> }).analyses.keys()]
            .map((file) => file.slice(root.length + 5))
            .sort();
        } finally {
          alone.close();
          writeFileSync(join(root, 'src/calls.tsx'), calls);
          rmSync(join(root, 'src/Stable.tsx'));
        }
      };
      copyFileSync(join(dirname(runtimeStub), 'jsx.d.ts'), join(root, 'src/jsx.d.ts'));
      expect(
        await analyzed(
          "import { startQuery } from './graphql';\nexport function Stable() { return startQuery().todos.length; }\n",
        ),
      ).toEqual(['calls.tsx']);
      // A list that declares it is looked at, and nothing else.
      expect(
        await analyzed(
          "import { startQuery } from './graphql';\nexport function Stable() { return startQuery({ stableUnder: ['done'] }).todos.map((todo) => todo.text).join(); }\n",
        ),
      ).toEqual(['Stable.tsx', 'calls.tsx']);
    },
    compileLimit(6),
  );

  it(
    "selects on a subscription's event what other screens show: nothing asks them again",
    () => {
      const event = () => operations().get('Live_toggledSubscription')!.document;
      expect(event()).toMatch(/text/);
      expect(event()).not.toMatch(/done/);
      edit('todo.text + todo.done');
      expect(event()).toMatch(/done/);
      edit('todo.text');
      expect(event()).not.toMatch(/done/);
    },
    compileLimit(3),
  );
});
