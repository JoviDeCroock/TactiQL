import { afterEach, describe, expect, it } from 'vitest';
import { guardData } from '../src/guard.ts';
import { setRuntimeGuard, unguarded, type OperationArtifact } from '../src/index.ts';

const artifact: OperationArtifact = { kind: 'query', name: 'TodoListQuery', id: 'list' };

const response = () => ({
  todos: [
    { __typename: 'Todo', id: 't1', text: 'Write', author: { __typename: 'User', name: 'Ada' } },
    { __typename: 'Todo', id: 't2', text: 'Ship', author: null },
  ],
  viewer: { __typename: 'User', name: 'Ada', nickname: undefined },
});

afterEach(() => setRuntimeGuard(true));

describe('the development guard', () => {
  it('throws for a field the response does not have, naming the operation, the field and where', () => {
    const data = guardData(response(), artifact) as any;
    expect(data.todos[0].text).toBe('Write');
    expect(() => data.todos[0].done).toThrow(
      'nogql: "done" was read from the data of TodoListQuery at todos.0, but the response has no "done"',
    );
    expect(() => data.todos[0].author.avatar).toThrow('at todos.0.author');
    expect(() => data.todos[0].done).toThrow('nogql why <file>:<line>:<column>');
    // Present but null or undefined is data, not a missing field.
    expect(data.todos[1].author).toBeNull();
    expect(data.viewer.nickname).toBeUndefined();
  });

  it('leaves alone what tools and frameworks probe for', () => {
    const data = guardData(response(), artifact) as any;
    const todo = data.todos[0];
    for (const key of ['then', 'toJSON', '$$typeof', 'nodeType', 'constructor', 'asymmetricMatch', '@@iterator', '__v_isRef']) {
      expect(() => todo[key], key).not.toThrow();
    }
    expect(todo.then).toBeUndefined();
    expect(todo[Symbol.iterator]).toBeUndefined();
    expect(todo[Symbol.toStringTag]).toBeUndefined();
    expect(data.todos[7]).toBeUndefined();
    expect(data.todos.length).toBe(2);
    expect(String(todo)).toBe('[object Object]');
    expect(todo.hasOwnProperty('id')).toBe(true);
  });

  it('behaves like the plain object for in, keys, JSON, spreading and equality', () => {
    const plain = response();
    const data = guardData(response(), artifact) as typeof plain;
    expect('text' in data.todos[0]!).toBe(true);
    expect('done' in data.todos[0]!).toBe(false);
    expect(Object.keys(data.todos[0]!)).toEqual(Object.keys(plain.todos[0]!));
    expect(JSON.stringify(data)).toBe(JSON.stringify(plain));
    expect({ ...data.todos[0] }).toEqual(plain.todos[0]);
    expect(data).toEqual(plain);
    expect(Array.isArray(data.todos)).toBe(true);
    expect(data.todos.map((todo) => todo.id)).toEqual(['t1', 't2']);
    // Spreading makes a plain object: the way to attach local state.
    const local = { ...data.todos[0]!, editing: true } as Record<string, unknown>;
    expect(() => local.missing).not.toThrow();
  });

  it('keeps identity stable, so memoization keeps working', () => {
    const raw = response();
    const data = guardData(raw, artifact);
    expect(guardData(raw, artifact)).toBe(data);
    expect(data.todos).toBe(data.todos);
    expect(data.todos[0]).toBe(data.todos[0]);
    expect(guardData(data, artifact)).toBe(data);
  });

  it('works on frozen data', () => {
    const raw = Object.freeze({ todo: Object.freeze({ id: 't1' }) });
    const data = guardData(raw, artifact) as any;
    expect(data.todo.id).toBe('t1');
  });

  it('hands out the plain data for structured cloning', () => {
    const raw = response();
    const data = guardData(raw, artifact);
    // The guard makes the structured clone algorithm copy the data its proxies wrap
    // (see clone.test.ts); `unguarded` gives that data where it cannot.
    expect(structuredClone(data.todos[0])).toEqual(raw.todos[0]);
    expect(structuredClone(unguarded(data.todos[0]))).toEqual(raw.todos[0]);
    expect(unguarded(data)).toBe(raw);
    expect(unguarded(raw)).toBe(raw);
    expect(unguarded('text')).toBe('text');
  });

  it('can be turned off, and is off in production', () => {
    const raw = response();
    setRuntimeGuard(false);
    expect(guardData(raw, artifact)).toBe(raw);
    setRuntimeGuard(true);
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      expect(guardData(raw, artifact)).toBe(raw);
    } finally {
      process.env.NODE_ENV = previous;
    }
  });
});
