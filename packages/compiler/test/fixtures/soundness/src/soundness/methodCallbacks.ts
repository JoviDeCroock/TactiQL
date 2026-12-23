import { startQuery } from '../graphql';

// A method of an object literal handed to a function of the project is followed as `{ get: (t) => ... }` is: with the
// data handed alongside it for the type parameter it is called with. Each returns 'todo 2' (was: refused, TACTIQL1020,
// or for a parameter typed by the plain values it reads, nothing read and nothing said).

function mcRun<V>(config: { get(value: V): string }, value: V) {
  return config.get(value);
}
async function mcRunAsync<V>(config: { get(value: V): Promise<string> }, value: V) {
  return await config.get(value);
}
function mcRunGenerator<V>(config: { get(value: V): Iterable<string> }, value: V) {
  return [...config.get(value)].join();
}
async function mcRunAsyncGenerator<V>(config: { get(value: V): AsyncIterable<string> }, value: V) {
  const out: string[] = [];
  for await (const each of config.get(value)) out.push(each);
  return out.join();
}
function mcRunNested<V>(config: { inner: { get(value: V): string } }, value: V) {
  return config.inner.get(value);
}
function mcText(t: { text: string }) {
  return t.text;
}

export function McExplicit() {
  const todo = startQuery().todo({ id: '2' })!;
  return mcRun<typeof todo>({ get(t) { return t.text; } }, todo);
}

export function McInferred() {
  const todo = startQuery().todo({ id: '2' })!;
  return mcRun({ get(t) { return t.text; } }, todo);
}

export async function McAsync() {
  const todo = startQuery().todo({ id: '2' })!;
  return await mcRunAsync({ async get(t) { return t.text; } }, todo);
}

export function McGenerator() {
  const todo = startQuery().todo({ id: '2' })!;
  return mcRunGenerator({ *get(t) { yield t.text; } }, todo);
}

export async function McAsyncGenerator() {
  const todo = startQuery().todo({ id: '2' })!;
  return await mcRunAsyncGenerator({ async *get(t) { yield t.text; } }, todo);
}

export function McComputed() {
  const todo = startQuery().todo({ id: '2' })!;
  return mcRun({ ['get'](t) { return t.text; } }, todo);
}

export function McNested() {
  const todo = startQuery().todo({ id: '2' })!;
  return mcRunNested({ inner: { get(t) { return t.text; } } }, todo);
}

export function McHeld() {
  const todo = startQuery().todo({ id: '2' })!;
  const config = { get(t: typeof todo) { return t.text; } };
  return mcRun(config, todo);
}

export function McPassedOn() {
  const todo = startQuery().todo({ id: '2' })!;
  return mcRun({ get(t) { return mcText(t); } }, todo);
}

export function McStructural() {
  const todo = startQuery().todo({ id: '2' })!;
  return mcRun({ get(t: { text: string }) { return t.text; } }, todo);
}

// A getter reads what its component holds, as any function written there does.
function mcShow(box: { readonly value: string }) {
  return box.value;
}
export function McGetter() {
  const todo = startQuery().todo({ id: '2' })!;
  return mcShow({ get value() { return todo.text; } });
}
