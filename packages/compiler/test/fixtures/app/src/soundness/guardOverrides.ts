import { startQuery } from '../graphql';
import { EagerHook, goMade, goShared, Hook, makeHook, OtherHost } from './guardOverridesMade';

// Each component calls a function of the project that calls a method whose override runs the
// prop's function (`p.toggle`, which turns `p.flags.on` on): the guard reads what it changes, so
// it widens, as for the call written in the component itself (`Inline`).
interface P {
  flags: { on: boolean };
  toggle: () => void;
}

class Steps {
  each(f: () => void): void {}
  go(f: () => void) {
    this.each(f);
  }
}
class EagerSteps extends Steps {
  override each(f: () => void) {
    f();
  }
}
export function TemplateMethod(p: P) {
  const q = startQuery();
  new EagerSteps().go(p.toggle);
  return p.flags.on ? q.viewer?.name : null;
}

const makeSteps = (): Steps => new EagerSteps();
export function TemplateMethodMade(p: P) {
  const q = startQuery();
  makeSteps().go(p.toggle);
  return p.flags.on ? q.viewer?.name : null;
}

class FieldHost {
  hook: Hook = new EagerHook();
  go(f: () => void) {
    this.hook.run(f);
  }
}
export function Field(p: P) {
  const q = startQuery();
  new FieldHost().go(p.toggle);
  return p.flags.on ? q.viewer?.name : null;
}

class ConstructedHost {
  hook: Hook;
  constructor(hook: Hook) {
    this.hook = hook;
  }
  go(f: () => void) {
    this.hook.run(f);
  }
}
export function Constructed(p: P) {
  const q = startQuery();
  new ConstructedHost(new EagerHook()).go(p.toggle);
  return p.flags.on ? q.viewer?.name : null;
}

class OptionalHost {
  hook?: Hook = new EagerHook();
  go(f: () => void) {
    this.hook?.run(f);
  }
}
export function Optional(p: P) {
  const q = startQuery();
  new OptionalHost().go(p.toggle);
  return p.flags.on ? q.viewer?.name : null;
}

class StaticHost {
  static hook: Hook = new EagerHook();
  static go(f: () => void) {
    StaticHost.hook.run(f);
  }
}
export function StaticField(p: P) {
  const q = startQuery();
  StaticHost.go(p.toggle);
  return p.flags.on ? q.viewer?.name : null;
}

function closureHost() {
  const hook: Hook = new EagerHook();
  return {
    go(f: () => void) {
      hook.run(f);
    },
  };
}
export function Closure(p: P) {
  const q = startQuery();
  closureHost().go(p.toggle);
  return p.flags.on ? q.viewer?.name : null;
}

const objectHost = {
  hook: new EagerHook() as Hook,
  go(f: () => void) {
    this.hook.run(f);
  },
};
export function ObjectField(p: P) {
  const q = startQuery();
  objectHost.go(p.toggle);
  return p.flags.on ? q.viewer?.name : null;
}

const shared: Hook = new EagerHook();
function runShared(f: () => void) {
  shared.run(f);
}
export function Helper(p: P) {
  const q = startQuery();
  runShared(p.toggle);
  return p.flags.on ? q.viewer?.name : null;
}

function runOn(hook: Hook, f: () => void) {
  hook.run(f);
}
export function HelperParameter(p: P) {
  const q = startQuery();
  runOn(new EagerHook(), p.toggle);
  return p.flags.on ? q.viewer?.name : null;
}

export function HelperOtherModule(p: P) {
  const q = startQuery();
  goShared(p.toggle);
  return p.flags.on ? q.viewer?.name : null;
}

export function HelperFactory(p: P) {
  const q = startQuery();
  goMade(p.toggle);
  return p.flags.on ? q.viewer?.name : null;
}

export function HostOtherModule(p: P) {
  const q = startQuery();
  new OtherHost().go(p.toggle);
  return p.flags.on ? q.viewer?.name : null;
}

export function MethodHeld(p: P) {
  const q = startQuery();
  const run = makeHook().run;
  run(p.toggle);
  return p.flags.on ? q.viewer?.name : null;
}

export function Inline(p: P) {
  const q = startQuery();
  shared.run(p.toggle);
  return p.flags.on ? q.viewer?.name : null;
}
