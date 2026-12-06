import { startQuery, type Todo } from '../graphql';

// A callback reaches the function that calls it inside an object, however the object
// is written. Each `pickX` calls `props.x` with a todo of its query.
const first = () => startQuery().todos({ limit: 1 })[0]!;

// Held in a const.
function pickHeld(props: { held: (t: Todo) => string }) {
  return props.held(first());
}
export function Held() {
  const props = { held: (t: Todo) => t.text };
  return pickHeld(props);
}

// A method, a getter returning one, a literal computed key.
function pickMethod(props: { method: (t: Todo) => string }) {
  return props.method(first());
}
export function Method() {
  return pickMethod({ method(t) { return t.text; } });
}

function pickGetter(props: { getter: (t: Todo) => string }) {
  return props.getter(first());
}
export function Getter() {
  return pickGetter({ get getter() { return (t: Todo) => t.text; } });
}

function pickKey(props: { key: (t: Todo) => string }) {
  return props.key(first());
}
export function ComputedKey() {
  return pickKey({ ['key']: (t) => t.text });
}

// Spread from a const, and overridden: only the last one runs.
function pickSpread(props: { spread: (t: Todo) => string }) {
  return props.spread(first());
}
export function SpreadConst() {
  const base = { spread: (t: Todo) => t.text };
  return pickSpread({ ...base });
}

function pickOverridden(props: { overridden: (t: Todo) => string }) {
  return props.overridden(first());
}
export function Overridden() {
  return pickOverridden({ ...{ overridden: (t: Todo) => t.author!.name }, overridden: (t) => t.text });
}

function pickLater(props: { later: (t: Todo) => string }) {
  return props.later(first());
}
export function OverriddenBySpread() {
  const later = { later: (t: Todo) => t.text };
  return pickLater({ later: (t) => t.author!.name, ...later });
}

// Read off a const object.
function pickMember(props: { member: (t: Todo) => string }) {
  return props.member(first());
}
export function Member() {
  const handlers = { member: (t: Todo) => t.text };
  return pickMember({ member: handlers.member });
}

// Handed a tuple spread.
function pickTuple(cb: (t: Todo) => string) {
  const args = [first()] as const;
  return cb(...args);
}
export function TupleSpread() {
  return pickTuple((t) => t.text);
}
