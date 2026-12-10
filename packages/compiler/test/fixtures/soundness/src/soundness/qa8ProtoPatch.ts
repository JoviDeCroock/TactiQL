import type { Todo } from '../graphql';
import { QaEach, QaHelp, QaHelpAssign, QaIn, QaLoop, QaLoopSub, QaOwn, QaOwnSet, QaUnrelated } from './qa8ProtoDefs';

// #3: a replacement applied in a loop over classes, from a const of this module.
const replaceLoop = { showLoop(todo: Todo) { return String(todo.done); } };
for (const C of [QaLoop, QaLoopSub]) Object.assign(C.prototype, replaceLoop);
// Its neighbours: forEach over classes, for…in over an object of them.
[QaEach].forEach((C) => {
  C.prototype.showEach = function (todo: Todo) { return String(todo.done); };
});
const byName = { a: QaIn };
for (const key in byName) byName[key as keyof typeof byName].prototype.showIn = (todo: Todo) => String(todo.done);
// #12: a helper given the class.
function setHelp(C: typeof QaHelp) {
  Object.assign(C.prototype, { showHelp(todo: Todo) { return String(todo.done); } });
}
setHelp(QaHelp);
function setHelpAssign(C: typeof QaHelpAssign) {
  C.prototype.showHelpAssign = (todo: Todo) => String(todo.done);
}
setHelpAssign(QaHelpAssign);
// #13: a const of other members only: `showUnrelated` stays the class's.
const other = { otherMember(todo: Todo) { return String(todo.done); } };
Object.assign(QaUnrelated.prototype, other);
// #25: onto the prototype of classes whose instances hold the member themselves.
Object.assign(QaOwn.prototype, { showOwn(todo: Todo) { return String(todo.done); } });
Object.setPrototypeOf(QaOwnSet.prototype, { showOwnSet(todo: Todo) { return String(todo.done); } });
