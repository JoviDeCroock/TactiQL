/**
 * What an editor asks of the reads of a module (reads.ts): the read at a position, or every read in a range, what it
 * selects and where it lands, from the module's analysis, as plain data.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, loadConfig, readAt, readsIn, resolveConfig, type BackendName } from '../src/index.ts';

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
