import type { Todo } from '../graphql';

export const mapText = (todo: Todo) => todo.text;
export const mapDone = (todo: Todo) => String(todo.done);
export const mapAuthor = (todo: Todo) => todo.author?.name ?? 'nobody';

// Exported and only read in other modules: what its entries hold.
export const handlers = new Map<string, (todo: Todo) => string>([['done', mapDone], ['author', mapAuthor]]);
export const byName = new Map([['done', mapDone], ['text', mapText]] as const);
// One another module adds to (xmapSetter.ts, which no reader imports).
export const added = new Map<string, (todo: Todo) => string>([['done', mapDone]]);
// One another module hands to a function (xmapHandOn.ts).
export const handed = new Map<string, (todo: Todo) => string>([['done', mapDone]]);
// A getter, and an object a computed key picks from.
export const withGetter = { get render() { return mapDone; } };
export const picks = { done: mapDone, author: mapAuthor };
// A ref made by hand: one another module assigns to (xmapSetter.ts), one nothing assigns to.
export const box: { current: (todo: Todo) => string } = { current: mapDone };
export const fixedBox: { current: (todo: Todo) => string } = { current: mapDone };
