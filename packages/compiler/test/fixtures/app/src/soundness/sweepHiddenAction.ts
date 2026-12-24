// Generated combinations: each form of hiddenCalls.ts, with the guard reading what the hidden function changes through one feature. Every guard widens.
import { startMutation, startQuery, useAction } from '../graphql';
import { each, useMemo } from './hooks';

interface P {
  on: boolean;
}
function noop() {}

export async function ForEach(p: P, f: () => void) {
  const mutation = startMutation();
  const [run] = useAction(async (id: string) => {
    [1].forEach(f);
    return mutation.deleteTodo({ id }, { refetch: false });
  });
  const q = startQuery();
  await run('1');
  return p.on ? q.viewer?.name : null;
}

export async function Executor(p: P, f: () => void) {
  const mutation = startMutation();
  const [run] = useAction(async (id: string) => {
    void new Promise<void>((resolve) => { f(); resolve(); });
    return mutation.deleteTodo({ id }, { refetch: false });
  });
  const q = startQuery();
  await run('1');
  return p.on ? q.viewer?.name : null;
}

export async function Memo(p: P, f: () => void) {
  const mutation = startMutation();
  const [run] = useAction(async (id: string) => {
    useMemo(f, []);
    return mutation.deleteTodo({ id }, { refetch: false });
  });
  const q = startQuery();
  await run('1');
  return p.on ? q.viewer?.name : null;
}

export async function Handlers(p: P, f: () => void) {
  const mutation = startMutation();
  const [run] = useAction(async (id: string) => {
    each({ onItem: f });
    return mutation.deleteTodo({ id }, { refetch: false });
  });
  const q = startQuery();
  await run('1');
  return p.on ? q.viewer?.name : null;
}

export async function Let(p: P, f: () => void) {
  const mutation = startMutation();
  const [run] = useAction(async (id: string) => {
    let g = noop; g = f; g();
    return mutation.deleteTodo({ id }, { refetch: false });
  });
  const q = startQuery();
  await run('1');
  return p.on ? q.viewer?.name : null;
}

export async function Getter(p: P, f: () => void) {
  const mutation = startMutation();
  const [run] = useAction(async (id: string) => {
    const o = { a: 1 }; Object.defineProperty(o, 'b', { get: f }); void (o as { b?: unknown }).b;
    return mutation.deleteTodo({ id }, { refetch: false });
  });
  const q = startQuery();
  await run('1');
  return p.on ? q.viewer?.name : null;
}
