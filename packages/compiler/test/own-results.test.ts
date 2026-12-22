/**
 * By default a mutation's document is made from its own call: no read on another screen changes
 * it, its persisted id or its line in the snapshot. A subscription's event still carries what other
 * screens show, since nothing asks them again after it. A call that says itself what is asked again
 * is told which fields of which queries its result leaves as they were.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, keptLines, mutationAsks, resolveConfig, type BackendName, type LinkedOperation } from '../src/index.ts';

const sdl = `
type Query { todo(id: ID!): Todo todos: [Todo!]! }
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
  const operations = () => new Map(compiler.check().operations.map((operation) => [operation.name.replace(/^calls_/, ''), operation] as const));
  const edit = (reads: string) => {
    writeFileSync(join(root, 'src/Page.tsx'), page(reads));
    compiler.update({ changed: [join(root, 'src/Page.tsx')] });
  };

  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-own-')));
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'schema.graphql'), sdl);
    writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { target: 'es2023', module: 'esnext', moduleResolution: 'bundler', jsx: 'preserve', strict: true, noEmit: true, skipLibCheck: true, types: [] }, include: ['src'] }));
    writeFileSync(join(root, 'src/calls.tsx'), calls);
    writeFileSync(join(root, 'src/Page.tsx'), page('todo.text'));
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
  }, compileLimit(5));
  afterAll(() => {
    compiler?.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('keeps a mutation\'s document and id when another screen reads more, or less, of its object', () => {
    const mutations = () => [...operations()].filter(([, operation]) => operation.kind === 'mutation').map(([name, { id, document }]) => [name, id, document]);
    const before = mutations();
    expect(before.map(([name]) => name)).toEqual(['Plain_toggleMutation', 'Shown_toggleMutation', 'Quiet_toggleMutation']);
    expect(before[0]![2]).not.toMatch(/text|done/);
    expect(before[1]![2]).toMatch(/done/);
    expect(before[1]![2]).not.toMatch(/text/);
    for (const reads of ['todo.text + todo.done', 'todo.comments({ first: 20 }).map((c) => c.body).join()', 'todo.id', 'todo.text']) {
      edit(reads);
      expect(mutations(), reads).toEqual(before);
    }
  }, compileLimit(3));

  it('says what the page does after it: asked again for the field the result does not have', () => {
    const all = operations();
    const queries = [...all.values()].filter((operation) => operation.kind === 'query');
    const rows = (name: string) => compiler.afterMutation(all.get(name)!, queries).rows.map((row) => `${row.query} ${row.outcome} ${row.why.map((why) => why.rule).join()}`);
    expect(rows('Plain_toggleMutation')).toEqual(['PageQuery asked reads Todo.text', 'Page_ListQuery asked list of Todo']);
  }, compileLimit(3));

  it('names what a call with refetch: false leaves as it was, beside what its result carries', () => {
    const kept = (name: string) => {
      const all = operations();
      const queries = [...all.values()].filter((operation) => operation.kind === 'query');
      const operation: LinkedOperation = all.get(name)!;
      return compiler.keptAfter(operation, queries, mutationAsks(operation, queries, [], compiler.afterMutation(operation, queries)));
    };
    edit('todo.text + todo.done');
    expect(kept('Quiet_toggleMutation')).toEqual([{ query: 'PageQuery', fields: ['Todo.text'] }, { query: 'Page_ListQuery', fields: ['Todo.text'] }]);
    expect(keptLines(kept('Quiet_toggleMutation')).slice(1)).toEqual(['#   PageQuery: Todo.text', '#   Page_ListQuery: Todo.text']);
    // Without its own refetch the cache's rule asks them: nothing is left as it was.
    expect(kept('Shown_toggleMutation')).toEqual([]);
    edit('todo.text');
  }, compileLimit(3));

  it('selects on a subscription\'s event what other screens show: nothing asks them again', () => {
    const event = () => operations().get('Live_toggledSubscription')!.document;
    expect(event()).toMatch(/text/);
    expect(event()).not.toMatch(/done/);
    edit('todo.text + todo.done');
    expect(event()).toMatch(/done/);
    edit('todo.text');
    expect(event()).not.toMatch(/done/);
  }, compileLimit(3));
});
