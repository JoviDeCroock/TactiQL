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
