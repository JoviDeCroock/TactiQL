/** What a new answer leaves unchanged keeps its objects (`keepObjects`): what is kept, and what never is. */
import { describe, expect, it } from 'vitest';
import { alwaysNew, keepObjects } from '../src/same-objects.ts';

type Data = Record<string, any>;
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const item = (id: string, text = id) => ({
  __typename: 'Todo',
  id,
  text,
  author: { __typename: 'User', id: `u${id}`, name: 'Ada' },
});

describe('keepObjects', () => {
  it('keeps every object and list of an equal answer, under a new root', () => {
    const before = { todos: [item('1'), item('2')], viewer: { name: 'Ada' } };
    const kept = keepObjects(before, copy(before)) as Data;
    expect(kept).not.toBe(before);
    expect(kept).toEqual(before);
    expect(kept.todos).toBe(before.todos);
    expect(kept.viewer).toBe(before.viewer);
  });

  it('gives new objects on the way to a changed field, and keeps the rest', () => {
    const before = { todos: [item('1'), item('2')] };
    const next = copy(before);
    next.todos[1]!.text = 'changed';
    const kept = keepObjects(before, next) as Data;
    expect(kept).toEqual(next);
    expect(kept.todos).not.toBe(before.todos);
    expect(kept.todos[0]).toBe(before.todos[0]);
    expect(kept.todos[1]).not.toBe(before.todos[1]);
    expect(kept.todos[1].author).toBe(before.todos[1]!.author);
  });

  it('finds the items of a list that moved: one added at the start, one taken out, another order, edges by their node', () => {
    const before = { todos: [item('1'), item('2'), item('3')] };
    const [one, two, three] = before.todos;
    const rows = (...items: object[]) => (keepObjects(before, copy({ todos: items })) as Data).todos as unknown[];
    const added = rows(item('0'), one!, two!, three!);
    expect(added.slice(1)).toEqual([one, two, three]);
    expect(added.slice(1).every((row, index) => row === before.todos[index])).toBe(true);
    expect(rows(one!, three!).map((row) => before.todos.indexOf(row as never))).toEqual([0, 2]);
    expect(rows(three!, one!, two!).map((row) => before.todos.indexOf(row as never))).toEqual([2, 0, 1]);

    const edges = { list: { edges: [{ node: item('1') }, { node: item('2') }] } };
    const moved = keepObjects(edges, copy({ list: { edges: [{ node: item('0') }, ...edges.list.edges] } })) as Data;
    expect(moved.list.edges[1]).toBe(edges.list.edges[0]);
    expect(moved.list.edges[2]).toBe(edges.list.edges[1]);
  });

  it('never puts one object at two places of a list, nor changes the data it is given', () => {
    const before = { todos: [item('1')] };
    const next = copy({ todos: [item('1', 'changed'), item('1')] });
    const given = copy(next);
    const kept = keepObjects(before, next) as Data;
    expect(kept).toEqual(given);
    expect(next).toEqual(given);
    expect(kept.todos[0].author).toBe(before.todos[0]!.author);
    expect(kept.todos[1].author).not.toBe(kept.todos[0].author);
  });

  it('tells a field added, taken out, null, and of another kind from an equal one', () => {
    const pairs: [Data, Data][] = [
      [{ a: { b: 1 } }, { a: { b: 1, c: 2 } }],
      [{ a: { b: 1, c: 2 } }, { a: { b: 1 } }],
      [{ a: { b: undefined } }, { a: { c: undefined } }],
      [{ a: { b: null } }, { a: { b: {} } }],
      [{ a: [] }, { a: {} }],
      [{ a: {} }, { a: [] }],
      [{ a: [1, 2] }, { a: [1] }],
      [{ a: { b: 0 } }, { a: { b: -0 } }],
      [{ a: { at: new Date(0) } }, { a: { at: new Date(1) } }],
    ];
    for (const [before, next] of pairs) {
      const kept = keepObjects(before, next) as Data;
      expect(kept).toStrictEqual(next);
      expect(kept.a).toBe(next.a);
    }
  });

  it('gives a new object where `alwaysNew` says so, with what it holds kept', () => {
    const before = { board: { id: 'b', todos: [item('1')] }, viewer: { name: 'Ada' } };
    alwaysNew(before.board);
    const kept = keepObjects(before, copy(before)) as Data;
    expect(kept.board).not.toBe(before.board);
    expect(kept.board.todos).toBe(before.board.todos);
    expect(kept.viewer).toBe(before.viewer);
  });
});
