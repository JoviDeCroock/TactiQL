import { startQuery } from '../graphql';
import { qaEach, qaHelp, qaHelpAssign, qaIn, qaLoop, qaOwn, qaOwnSet, qaUnrelated } from './qa8ProtoDefs';
import './qa8ProtoPatch';

// Each calls a method qa8ProtoPatch.ts may have replaced: what runs is what the bundle leaves there.
export function Loop() {
  return qaLoop.showLoop(startQuery().todos({ limit: 1 })[0]!);
}
export function Each() {
  return qaEach.showEach(startQuery().todos({ limit: 2 })[0]!);
}
export function In() {
  return qaIn.showIn(startQuery().todos({ limit: 3 })[0]!);
}
export function Help() {
  return qaHelp.showHelp(startQuery().todos({ limit: 4 })[0]!);
}
export function HelpAssign() {
  return qaHelpAssign.showHelpAssign(startQuery().todos({ limit: 5 })[0]!);
}
export function Unrelated() {
  return qaUnrelated.showUnrelated(startQuery().todos({ limit: 6 })[0]!);
}
export function Own() {
  return qaOwn.showOwn(startQuery().todos({ limit: 7 })[0]!);
}
export function OwnSet() {
  return qaOwnSet.showOwnSet(startQuery().todos({ limit: 8 })[0]!);
}
