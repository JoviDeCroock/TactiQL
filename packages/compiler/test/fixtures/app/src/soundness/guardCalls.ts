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
