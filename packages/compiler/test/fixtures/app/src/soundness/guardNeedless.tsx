import { startQuery } from '../graphql';
import { inspect } from './inspect';

// Guards that nothing between the start and the read can change: each keeps its `@include`
// (`Keep*`), next to the ones that can (`Wide*`).

// A handler runs after this render, whether it writes or calls.
export function KeepJsxWrite(p: { on: boolean }) {
  const q = startQuery();
  const element = <div onClick={() => { p.on = true; }} />;
  return p.on ? [element, q.viewer?.name] : null;
}

export function KeepJsxCall(p: { on: boolean; enable: () => void }) {
  const q = startQuery();
  const element = <div onClick={() => p.enable()} />;
  return p.on ? [element, q.viewer?.name] : null;
}

// A constructor in sight that runs the callback it is given right away: the callback is in sight too.
class Box {
  constructor(callback: () => void) {
    callback();
  }
}

export function KeepKnownCallbackToConstructor(p: { on: boolean }) {
  const q = startQuery();
  new Box(() => {});
  return p.on ? q.viewer?.name : null;
}

export function WideUnknownCallbackToConstructor(p: { on: boolean }, callback: () => void) {
  const q = startQuery();
  new Box(callback);
  return p.on ? q.viewer?.name : null;
}

// A constructor that keeps the callback and never runs it here.
class Holder {
  held: () => void;
  constructor(callback: () => void) {
    this.held = callback;
  }
}

export function KeepStoredByConstructor(p: { on: boolean }, callback: () => void) {
  const q = startQuery();
  new Holder(callback);
  return p.on ? q.viewer?.name : null;
}

// A helper that hands its parameter to a library: as at the call site, only an object the guard reads counts.
function log(value: object) {
  inspect(value);
}

export function KeepHelperHandsOther(p: { on: boolean }, other: { n: number }) {
  const q = startQuery();
  log(other);
  return p.on ? q.viewer?.name : null;
}

export function WideHelperHandsGuard(p: { on: boolean }) {
  const q = startQuery();
  log(p);
  return p.on ? q.viewer?.name : null;
}

export function WideDirectHandsGuard(p: { on: boolean }) {
  const q = startQuery();
  inspect(p);
  return p.on ? q.viewer?.name : null;
}

// A helper that hands a module object to a library: it may be anything's.
const shared = { on: false };
function logShared() {
  inspect(shared);
}

export function WideHelperHandsModule() {
  const q = startQuery();
  logShared();
  return shared.on ? q.viewer?.name : null;
}
