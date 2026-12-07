import { startQuery } from '../graphql';

// A call the compiler cannot see into may change what a guard reads: the guard is
// widened, unless it reads only locals that never escaped (nothing out of sight holds them).

function setOn(p: { on: boolean }) {
  p.on = true;
}

export function GuardBound(p: { on: boolean }) {
  const q = startQuery();
  const enable = setOn.bind(null, p);
  enable();
  return p.on ? q.viewer?.name : null;
}

export function GuardHeld(p: { on: boolean; enable: () => void }) {
  const q = startQuery();
  p.enable();
  return p.on ? q.viewer?.name : null;
}

export function GuardMade(p: { on: boolean }, make: (o: { on: boolean }) => () => void) {
  const enable = make(p);
  const q = startQuery();
  enable();
  return p.on ? q.viewer?.name : null;
}

export function GuardLocal(p: { on: boolean }, tick: () => void) {
  const o = { on: p.on };
  const q = startQuery();
  tick();
  return o.on ? q.viewer?.name : null;
}

// A project function the compiler follows, which calls what it is given: a callback it
// cannot see runs as if it were called here.
function call(callback: () => void) {
  callback();
}

export function GuardThroughHelper(p: { on: boolean }, callback: () => void) {
  const q = startQuery();
  call(callback);
  return p.on ? q.viewer?.name : null;
}

const shown = { on: false };

export function GuardModuleThroughHelper(callback: () => void) {
  const q = startQuery();
  call(callback);
  return shown.on ? q.viewer?.name : null;
}

// Every object on the way to what the guard reads must be one nothing else holds.
export function GuardNestedAlias(p: { on: boolean }, callback: () => void) {
  const local = { p };
  const q = startQuery();
  callback();
  return local.p.on ? q.viewer?.name : null;
}

// Calls the compiler cannot see into, however they are written, and objects held elsewhere
// however they got there: each widens the guard.

class Box {
  held: { on: boolean };
  constructor(held: { on: boolean }, callback: () => void) {
    this.held = held;
    callback();
  }
}

export function GuardConstructor(p: { on: boolean }, callback: () => void) {
  const q = startQuery();
  new Box(p, callback);
  return p.on ? q.viewer?.name : null;
}

export function GuardClassHeld(p: { on: boolean }, Made: new () => unknown) {
  const q = startQuery();
  new Made();
  return p.on ? q.viewer?.name : null;
}

export function GuardStored(list: { on: boolean }[], callback: () => void) {
  const o = { on: false };
  list.push(o);
  const q = startQuery();
  callback();
  return o.on ? q.viewer?.name : null;
}

function settings() {
  return shown;
}

export function GuardReturned(callback: () => void) {
  const o = settings();
  const q = startQuery();
  callback();
  return o.on ? q.viewer?.name : null;
}

export function GuardGetter(p: { on: boolean }, callback: () => void) {
  const o = { get on() { return p.on; } };
  const q = startQuery();
  callback();
  return o.on ? q.viewer?.name : null;
}

function* steps(callback: () => void) {
  callback();
  yield 1;
}

export function GuardIterated(p: { on: boolean }, callback: () => void) {
  const iterator = steps(callback);
  const q = startQuery();
  for (const step of iterator) void step;
  return p.on ? q.viewer?.name : null;
}

export function GuardEach(items: { on: boolean }[], callback: () => void) {
  const q = startQuery();
  for (const item of items) {
    callback();
    if (item.on) return q.viewer?.name;
  }
  return null;
}

export function GuardTagged(p: { on: boolean }, tag: (strings: TemplateStringsArray) => string) {
  const q = startQuery();
  void tag`on`;
  return p.on ? q.viewer?.name : null;
}

export function GuardOptionalCall(p: { on: boolean; enable?: () => void }) {
  const q = startQuery();
  p.enable?.();
  return p.on ? q.viewer?.name : null;
}

export function GuardInvoked(p: { on: boolean; enable: () => void }) {
  const q = startQuery();
  p.enable.call(p);
  return p.on ? q.viewer?.name : null;
}

export function GuardClosure(callback: () => void) {
  const o = { on: false };
  const enable = () => {
    o.on = true;
  };
  const q = startQuery();
  enable();
  return o.on ? q.viewer?.name : null;
}

class Trigger {
  callback: () => void;
  constructor(callback: () => void) {
    this.callback = callback;
  }
  get fired() {
    this.callback();
    return true;
  }
}

export function GuardGetterRuns(p: { on: boolean }, callback: () => void) {
  const trigger = new Trigger(() => {});
  trigger.callback = callback;
  const q = startQuery();
  void trigger.fired;
  return p.on ? q.viewer?.name : null;
}

export function GuardSpread(p: { on: boolean }, callback: () => void) {
  const iterator = steps(callback);
  const q = startQuery();
  void [...iterator];
  return p.on ? q.viewer?.name : null;
}
