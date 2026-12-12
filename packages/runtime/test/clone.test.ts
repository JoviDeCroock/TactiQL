import { afterEach, describe, expect, it } from 'vitest';
import { guardData } from '../src/guard.ts';
import { setRuntimeGuard, unguarded, type OperationArtifact } from '../src/index.ts';

// Each test file runs in its own module and global scope, so nothing is installed yet.
const native = {
  structuredClone: globalThis.structuredClone,
  port: MessagePort.prototype.postMessage,
  channel: BroadcastChannel.prototype.postMessage,
};

/** Stands in for the browser's `History` and IndexedDB, which node does not have. */
const g = globalThis as Record<string, unknown>;
class FakeHistory {
  states: unknown[] = [];
  pushState(data: unknown, _unused: string, url?: string): void {
    this.states.push([native.structuredClone(data), url]);
  }
  replaceState(data: unknown): void {
    this.states.push(native.structuredClone(data));
  }
}
class FakeStore {
  put(value: unknown, key?: string): unknown {
    return [native.structuredClone(value), key];
  }
}
g.History = FakeHistory;
g.IDBObjectStore = FakeStore;

const artifact: OperationArtifact = { kind: 'query', name: 'TodoListQuery', id: 'list' };
const response = () => ({
  todos: [
    { __typename: 'Todo', id: 't1', text: 'Write', author: { __typename: 'User', name: 'Ada' } },
    { __typename: 'Todo', id: 't2', text: 'Ship', author: null },
  ],
});

afterEach(() => setRuntimeGuard(true));

function received(port: { onmessage: unknown }): Promise<unknown> {
  return new Promise((resolve) => {
    port.onmessage = (event: { data: unknown }) => resolve(event.data);
  });
}

describe('structured cloning of guarded data', () => {
  // These run first: installing is once per realm and cannot be undone.
  it('installs nothing with the guard off or in production', () => {
    setRuntimeGuard(false);
    guardData(response(), artifact);
    setRuntimeGuard(true);
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      guardData(response(), artifact);
    } finally {
      process.env.NODE_ENV = previous;
    }
    expect(globalThis.structuredClone).toBe(native.structuredClone);
    expect(MessagePort.prototype.postMessage).toBe(native.port);
    expect(BroadcastChannel.prototype.postMessage).toBe(native.channel);
  });

  it('installs once, when the guard first wraps data, keeping names and arity', () => {
    guardData(response(), artifact);
    const wrapped = globalThis.structuredClone;
    expect(wrapped).not.toBe(native.structuredClone);
    expect(MessagePort.prototype.postMessage).not.toBe(native.port);
    expect(wrapped.name).toBe('structuredClone');
    expect(wrapped.length).toBe(native.structuredClone.length);
    guardData(response(), artifact);
    expect(globalThis.structuredClone).toBe(wrapped);
  });

  it('clones guarded data like the plain data, into plain data', () => {
    const raw = response();
    const data = guardData(raw, artifact);
    const todo = structuredClone(data.todos[0]!);
    expect(todo).toEqual(raw.todos[0]);
    expect(unguarded(todo)).toBe(todo);
    expect(unguarded(todo.author)).toBe(todo.author);
    expect((todo as Record<string, unknown>).done).toBeUndefined();
    expect(structuredClone(data)).toEqual(raw);
  });

  it('finds guarded data inside plain containers, keeping shared references and cycles', () => {
    const raw = response();
    const data = guardData(raw, artifact);
    const todo = data.todos[0]!;
    // A spread copies the fields, which the guard hands out wrapped.
    const local = { ...todo, editing: true };
    const box: Record<string, unknown> = {
      local,
      again: todo,
      list: data.todos.map((t) => t),
      byId: new Map([[todo.id, todo]]),
      set: new Set([todo]),
      sparse: [, todo],
    };
    box.self = box;
    const copy = structuredClone(box) as typeof box & { local: typeof local; list: unknown[] };
    expect(copy.local).toEqual({ ...raw.todos[0], editing: true });
    expect(copy.list).toEqual(raw.todos);
    expect(copy.again).toBe(copy.list[0]);
    expect((copy.byId as Map<string, unknown>).get('t1')).toBe(copy.again);
    expect([...(copy.set as Set<unknown>)][0]).toBe(copy.again);
    expect(0 in (copy.sparse as unknown[])).toBe(false);
    expect(copy.self).toBe(copy);
  });

  it('still throws the original error for values it did not make uncloneable', () => {
    const data = guardData(response(), artifact);
    const fn = { run() {} };
    let expected: unknown;
    try {
      native.structuredClone(fn);
    } catch (error) {
      expected = error;
    }
    expect(() => structuredClone(fn)).toThrow((expected as Error).message);
    expect(() => structuredClone(new Proxy({}, {}))).toThrow(expect.objectContaining({ name: 'DataCloneError' }));
    // Guarded data next to something uncloneable: the retry fails on that, as production would.
    expect(() => structuredClone({ todo: data.todos[0], fn })).toThrow((expected as Error).message);
  });

  it('does not detach transferred buffers on the failed first attempt', () => {
    const data = guardData(response(), artifact);
    const buffer = new ArrayBuffer(8);
    const copy = structuredClone({ todo: data.todos[0], buffer }, { transfer: [buffer] });
    expect(buffer.byteLength).toBe(0);
    expect(copy.buffer.byteLength).toBe(8);
  });

  it('posts guarded data through message ports and broadcast channels', async () => {
    const raw = response();
    const data = guardData(raw, artifact);
    const { port1, port2 } = new MessageChannel();
    const viaPort = received(port2);
    port1.postMessage(data.todos[0]);
    expect(await viaPort).toEqual(raw.todos[0]);
    port1.close();
    port2.close();

    const sender = new BroadcastChannel('tactiql-clone-test');
    const receiver = new BroadcastChannel('tactiql-clone-test');
    const viaChannel = received(receiver);
    sender.postMessage(data.todos);
    expect(await viaChannel).toEqual(raw.todos);
    sender.close();
    receiver.close();
  });

  it('wraps history and IndexedDB methods on their prototypes, keeping this and the other arguments', () => {
    const raw = response();
    const data = guardData(raw, artifact);
    const history = new FakeHistory();
    history.pushState(data.todos[0], '', '/todos/t1');
    history.replaceState(data.todos[1]);
    expect(history.states).toEqual([[raw.todos[0], '/todos/t1'], raw.todos[1]]);
    expect(new FakeStore().put(data.todos[0], 'key')).toEqual([raw.todos[0], 'key']);
  });
});
