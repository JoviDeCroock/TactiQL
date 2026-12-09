// Hooks whose override runs what it is given, and helpers of another module that call one.
export class Hook {
  run(f: () => void): void {}
}
export class EagerHook extends Hook {
  override run(f: () => void) {
    f();
  }
}
export function makeHook(): Hook {
  return new EagerHook();
}
export const sharedHook: Hook = new EagerHook();
export function goShared(f: () => void) {
  sharedHook.run(f);
}
export function goMade(f: () => void) {
  makeHook().run(f);
}
export class OtherHost {
  hook: Hook = new EagerHook();
  go(f: () => void) {
    this.hook.run(f);
  }
}
