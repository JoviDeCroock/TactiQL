import type { Todo } from '../graphql';

// Classes another module (qa8ProtoPatch.ts) replaces a method of, through a value that is no class name (QA pass 8,
// #3, #12, #13, #25). Each has members of its own names: a write onto a prototype counts for every class of its type.
export class QaLoop { showLoop(todo: Todo) { return todo.text; } }
export class QaLoopSub extends QaLoop {}
export class QaEach { showEach(todo: Todo) { return todo.text; } }
export class QaIn { showIn(todo: Todo) { return todo.text; } }
export class QaHelp { showHelp(todo: Todo) { return todo.text; } }
export class QaHelpAssign { showHelpAssign(todo: Todo) { return todo.text; } }
export class QaUnrelated { showUnrelated(todo: Todo) { return todo.text; } }
// A field: each instance holds its own `showOwn`, which nothing written onto the prototype reaches.
export class QaOwn { showOwn = (todo: Todo) => todo.text; }
export class QaOwnSet { showOwnSet = (todo: Todo) => todo.text; }

export const qaLoop = new QaLoop();
export const qaEach = new QaEach();
export const qaIn = new QaIn();
export const qaHelp = new QaHelp();
export const qaHelpAssign = new QaHelpAssign();
export const qaUnrelated = new QaUnrelated();
export const qaOwn = new QaOwn();
export const qaOwnSet = new QaOwnSet();
