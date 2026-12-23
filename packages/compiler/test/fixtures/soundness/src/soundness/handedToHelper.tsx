import { startQuery, type Todo } from '../graphql';

// A generic helper of the project that calls the function it is given with the data it is given: the function is
// judged where it is passed, as `todos.map(f)` judges it. (Was: every one of these said "followed at the call" and
// selected nothing for any function but one written there or named with a parameter of a schema type.)
function hhEach<T, R>(items: readonly T[], show: (item: T) => R) { return items.map((item) => show(item)); }
function hhWhole<T>(items: readonly T[], show: (items: readonly T[]) => unknown) { return show(items); }
declare function hhOpaque(todo: Todo): string;
declare const hhOpaqueConst: (todo: Todo) => string;
declare function hhOpaqueList(todos: readonly Todo[]): string;
const hhHeld: ((todo: Todo) => string)[] = [(todo) => todo.text];
const hhHeldList: ((todos: readonly Todo[]) => unknown)[] = [(todos) => todos[0]?.text];
const hhKeyed: Record<string, (todo: Todo) => string> = { a: (todo) => todo.text };
function hhNamed(todo: Todo) { return todo.text; }
function hhNamedList(todos: readonly Todo[]) { return todos.map((todo) => todo.text).join(); }

export function HhDeclared() { return <ul>{hhEach(startQuery().todos({ limit: 2 }), hhOpaque)}</ul>; }
export function HhDeclaredConst() { return <ul>{hhEach(startQuery().todos({ limit: 2 }), hhOpaqueConst)}</ul>; }
export function HhHeld({ i }: { i: number }) { return <ul>{hhEach(startQuery().todos({ limit: 2 }), hhHeld[i]!)}</ul>; }
export function HhKeyed({ i }: { i: number }) { return <ul>{hhEach(startQuery().todos({ limit: 2 }), hhKeyed['a' + i]!)}</ul>; }
export function HhJson() { return <ul>{hhEach(startQuery().todos({ limit: 2 }), JSON.stringify)}</ul>; }
export function HhUnknown() { return <ul>{hhEach(startQuery().todos({ limit: 2 }), (todo: unknown) => (todo as { text: string }).text)}</ul>; }
export function HhStructural() { return <ul>{hhEach(startQuery().todos({ limit: 2 }), (todo: { text: string }) => todo.text)}</ul>; }
export function HhArguments() { return <ul>{hhEach(startQuery().todos({ limit: 2 }), function () { return arguments[0].text; })}</ul>; }
export function HhRestAny() { return <ul>{hhEach(startQuery().todos({ limit: 2 }), (...todo: any[]) => todo[0].text)}</ul>; }
export function HhBound() { return <ul>{hhEach(startQuery().todos({ limit: 2 }), hhNamed.bind(null))}</ul>; }
export function HhNamed() { return <ul>{hhEach(startQuery().todos({ limit: 2 }), hhNamed)}</ul>; }

// With the list: followed where the function given one item is.
export function hhListDeclared() { return hhWhole(startQuery().todos({ limit: 2 }), hhOpaqueList); }
export function hhListHeld(i: number) { return hhWhole(startQuery().todos({ limit: 2 }), hhHeldList[i]!); }
export function hhListJson() { return hhWhole(startQuery().todos({ limit: 2 }), JSON.stringify); }
export function hhListWritten() { return hhWhole(startQuery().todos({ limit: 2 }), (todos) => todos[0]?.text); }
export function hhListRest() { return hhWhole(startQuery().todos({ limit: 2 }), (...todos) => todos[0][0]?.text); }
export function hhListRestAny() { return hhWhole(startQuery().todos({ limit: 2 }), (...todos: any[]) => todos[0][0].text); }
export function hhListBound() { return hhWhole(startQuery().todos({ limit: 2 }), hhNamedList.bind(null)); }
export function hhListStructural() { return hhWhole(startQuery().todos({ limit: 2 }), (todos: readonly { text: string }[]) => todos[0]?.text); }
export function hhListNamed() { return hhWhole(startQuery().todos({ limit: 2 }), hhNamedList); }

// A library's list method: the forms it missed too.
export function hhMapKeys() { return startQuery().todos({ limit: 2 }).map(Object.keys).join(); }
export function hhMapArguments() { return startQuery().todos({ limit: 2 }).map(function () { return arguments[0].text; }).join(); }
export function hhMapRestAny() { return startQuery().todos({ limit: 2 }).map((...todo: any[]) => todo[0].text).join(); }
