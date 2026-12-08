// Generated combinations: each form of hiddenCalls.ts, with the guard reading what the hidden function changes through one feature. Every guard widens.
import { startMutation, startQuery, useAction } from '../graphql';
import { each, useMemo } from './hooks';

interface P {
  on: boolean;
}
function noop() {}
const FLAGS = { on: false };

export function ForEach(p: P, outer: () => void) {
  const f = () => { outer(); FLAGS.on = p.on; };
  const q = startQuery();
  [1].forEach(f);
  return FLAGS.on ? q.viewer?.name : null;
}

export function Executor(p: P, outer: () => void) {
  const f = () => { outer(); FLAGS.on = p.on; };
  const q = startQuery();
  void new Promise<void>((resolve) => { f(); resolve(); });
  return FLAGS.on ? q.viewer?.name : null;
}

export function Memo(p: P, outer: () => void) {
  const f = () => { outer(); FLAGS.on = p.on; };
  const q = startQuery();
  useMemo(f, []);
  return FLAGS.on ? q.viewer?.name : null;
}

export function Handlers(p: P, outer: () => void) {
  const f = () => { outer(); FLAGS.on = p.on; };
  const q = startQuery();
  each({ onItem: f });
  return FLAGS.on ? q.viewer?.name : null;
}

export function Let(p: P, outer: () => void) {
  const f = () => { outer(); FLAGS.on = p.on; };
  const q = startQuery();
  let g = noop; g = f; g();
  return FLAGS.on ? q.viewer?.name : null;
}

export function Getter(p: P, outer: () => void) {
  const f = () => { outer(); FLAGS.on = p.on; };
  const q = startQuery();
  const o = { a: 1 }; Object.defineProperty(o, 'b', { get: f }); void (o as { b?: unknown }).b;
  return FLAGS.on ? q.viewer?.name : null;
}
