import { startMutation, startQuery, startSubscription } from '../graphql';
import { bump, count, defaults } from './counter';

// A property changed after the query starts would be sent with its old value.
export function Incremented(p: { limit: number }) {
  const q = startQuery();
  p.limit++;
  return q.todos({ limit: p.limit })[0]?.text;
}

export function Replaced(p: { opts: { limit: number } }) {
  const q = startQuery();
  p.opts = { limit: 42 };
  return q.todos({ limit: p.opts.limit })[0]?.text;
}

export function LoopAssigned(p: { n: number }) {
  const q = startQuery();
  for (p.n of [2]) bump();
  return q.todos({ limit: p.n })[0]?.text;
}

export function Imported() {
  const q = startQuery();
  bump();
  return q.todos({ limit: count })[0]?.text;
}

export async function AfterMutation(o: { size: number }) {
  const added = await startMutation().addTodo({ text: 'x' });
  o.size++;
  return added.author?.avatar({ size: o.size });
}

export function AfterSubscribe(p: { size: number }) {
  const result = startSubscription().todoAdded({}, (_previous: string | null | undefined, todo) => todo.author?.avatar({ size: p.size }) ?? null);
  p.size++;
  return result;
}

function bumpOne(o: { n: number }) {
  o.n++;
}

function bumpInner(o: { inner: { n: number } }) {
  bumpOne(o.inner);
}

// Calls that change the object after the query starts.
export function Assigned(p: { n: number }) {
  const q = startQuery();
  Object.assign(p, { n: 2 });
  return q.todos({ limit: p.n })[0]?.text;
}

export function Helper(p: { n: number }) {
  const q = startQuery();
  bumpOne(p);
  return q.todos({ limit: p.n })[0]?.text;
}

export function HelperOfHelper(p: { inner: { n: number } }) {
  const q = startQuery();
  bumpInner(p);
  return q.todos({ limit: p.inner.n })[0]?.text;
}

export function Pushed(p: { ns: number[] }) {
  const q = startQuery();
  p.ns.push(2);
  return q.todos({ limit: p.ns.length })[0]?.text;
}

export function Defined(p: { n: number }) {
  const q = startQuery();
  Object.defineProperty(p, 'n', { value: 2 });
  return q.todos({ limit: p.n })[0]?.text;
}

export function ReflectSet(p: { n: number }) {
  const q = startQuery();
  Reflect.set(p, 'n', 2);
  return q.todos({ limit: p.n })[0]?.text;
}

// Changed through another name for the same object.
export function Destructured(p: { o: { n: number } }) {
  const q = startQuery();
  const { o } = p;
  o.n++;
  return q.todos({ limit: p.o.n })[0]?.text;
}

export function Aliased(p: { o: { n: number } }) {
  const q = startQuery();
  const o = p.o;
  o.n++;
  return q.todos({ limit: p.o.n })[0]?.text;
}

// An object imported from another module, changed here.
export function ImportedObject() {
  const q = startQuery();
  defaults.n++;
  return q.todos({ limit: defaults.n })[0]?.text;
}

// A local object made with a prop, its member changed after the query starts: the member is
// a slot of the literal, which the write replaces (the prop itself is unchanged), directly,
// a whole object member, and through another name.
export function LocalSlot({ size }: { size: number }) {
  const filter = { limit: size };
  const q = startQuery();
  filter.limit++;
  return q.todos({ limit: filter.limit })[0]?.text;
}

export function LocalMember(p: { opts: { limit: number } }) {
  const filter = { opts: p.opts };
  const q = startQuery();
  filter.opts = { limit: 3 };
  return q.todos({ limit: filter.opts.limit })[0]?.text;
}

export function LocalAlias({ size }: { size: number }) {
  const filter = { limit: size };
  const other = filter;
  const q = startQuery();
  other.limit = 9;
  return q.todos({ limit: filter.limit })[0]?.text;
}
