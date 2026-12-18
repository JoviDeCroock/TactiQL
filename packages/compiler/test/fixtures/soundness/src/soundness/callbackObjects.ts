import { startQuery, type Todo } from '../graphql';

// A callback reaches the function that calls it inside an object, however the object
// is written. Each `pickX` calls `props.x` with a todo of its own query.

// Held in a const.
function pickHeld(props: { held: (t: Todo) => string }) {
  return props.held(startQuery().todos({ limit: 1 })[0]!);
}
export function Held() {
  const props = { held: (t: Todo) => t.text };
  return pickHeld(props);
}

// A method, a getter returning one, a literal computed key.
function pickMethod(props: { method: (t: Todo) => string }) {
  return props.method(startQuery().todos({ limit: 1 })[0]!);
}
export function Method() {
  return pickMethod({ method(t) { return t.text; } });
}

function pickGetter(props: { getter: (t: Todo) => string }) {
  return props.getter(startQuery().todos({ limit: 1 })[0]!);
}
export function Getter() {
  return pickGetter({ get getter() { return (t: Todo) => t.text; } });
}

function pickKey(props: { key: (t: Todo) => string }) {
  return props.key(startQuery().todos({ limit: 1 })[0]!);
}
export function ComputedKey() {
  return pickKey({ ['key']: (t) => t.text });
}

// Spread from a const, and overridden: only the last one runs.
function pickSpread(props: { spread: (t: Todo) => string }) {
  return props.spread(startQuery().todos({ limit: 1 })[0]!);
}
export function SpreadConst() {
  const base = { spread: (t: Todo) => t.text };
  return pickSpread({ ...base });
}

function pickOverridden(props: { overridden: (t: Todo) => string }) {
  return props.overridden(startQuery().todos({ limit: 1 })[0]!);
}
export function Overridden() {
  return pickOverridden({ ...{ overridden: (t: Todo) => t.author!.name }, overridden: (t) => t.text });
}

function pickLater(props: { later: (t: Todo) => string }) {
  return props.later(startQuery().todos({ limit: 1 })[0]!);
}
export function OverriddenBySpread() {
  const later = { later: (t: Todo) => t.text };
  // @ts-expect-error: the spread replaces `later`, on purpose
  return pickLater({ later: (t) => t.author!.name, ...later });
}

// Read off a const object.
function pickMember(props: { member: (t: Todo) => string }) {
  return props.member(startQuery().todos({ limit: 1 })[0]!);
}
export function Member() {
  const handlers = { member: (t: Todo) => t.text };
  return pickMember({ member: handlers.member });
}

// Called with a spread tuple, after an explicit argument, or a spread list.
function pickTuple(cb: (t: Todo) => string) {
  const args = [startQuery().todos({ limit: 1 })[0]!] as const;
  return cb(...args);
}
export function TupleSpread() {
  return pickTuple((t) => t.text);
}

function pickAfter(cb: (t: Todo, u: Todo) => string) {
  const todos = startQuery().todos({ limit: 2 });
  const rest: [Todo] = [todos[1]!];
  return cb(todos[0]!, ...rest);
}
export function SpreadAfter() {
  return pickAfter((t, u) => `${t.text} ${u.done}`);
}

function pickList(cb: (t: Todo, u: Todo) => string) {
  const todos = startQuery().todos({ limit: 2 });
  // @ts-expect-error: a list spread into a call, on purpose
  return cb(...todos);
}
export function SpreadList() {
  return pickList((t, u) => `${t.text} ${u.done}`);
}
