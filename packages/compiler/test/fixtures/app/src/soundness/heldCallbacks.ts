import { startQuery } from '../graphql';

// A generic function hands back what a callback it is given returns, wherever the
// callback sits in what it is given. Each reads `text` of todo 2.
async function direct<T>(make: () => Promise<T>) {
  return await make();
}

async function property<T>(props: { make: () => Promise<T> }) {
  return await props.make();
}

function propertySync<T>(props: { make: () => T }) {
  return props.make();
}

async function destructured<T>({ make }: { make: () => Promise<T> }) {
  return await make();
}

async function bracket<T>(props: { make: () => Promise<T> }) {
  return await props['make']();
}

async function method<T>(props: { make(): Promise<T> }) {
  return await props.make();
}

async function nested<T>(props: { inner: { make: () => Promise<T> } }) {
  return await props.inner.make();
}

async function element<T>(makers: [() => Promise<T>]) {
  return await makers[0]();
}

async function either<T>(props: { make: () => Promise<T>; other: () => Promise<T> }, first: boolean) {
  return await (first ? props.make() : props.other());
}

export async function Direct() {
  const q = startQuery();
  return (await direct(async () => q.todo({ id: '2' })!)).text;
}

export async function Property() {
  const q = startQuery();
  return (await property({ make: async () => q.todo({ id: '2' })! })).text;
}

export function PropertySync() {
  const q = startQuery();
  return propertySync({ make: () => q.todo({ id: '2' })! }).text;
}

export async function Destructured() {
  const q = startQuery();
  return (await destructured({ make: async () => q.todo({ id: '2' })! })).text;
}

export async function Bracket() {
  const q = startQuery();
  return (await bracket({ make: async () => q.todo({ id: '2' })! })).text;
}

export async function Method() {
  const q = startQuery();
  return (await method({ async make() { return q.todo({ id: '2' })!; } })).text;
}

export async function Shorthand() {
  const q = startQuery();
  const make = async () => q.todo({ id: '2' })!;
  return (await property({ make })).text;
}

export async function Declared() {
  const q = startQuery();
  async function make() {
    return q.todo({ id: '2' })!;
  }
  return (await property({ make })).text;
}

export async function Nested() {
  const q = startQuery();
  return (await nested({ inner: { make: async () => q.todo({ id: '2' })! } })).text;
}

export async function Element() {
  const q = startQuery();
  return (await element([async () => q.todo({ id: '2' })!])).text;
}

export async function Either() {
  const q = startQuery();
  return (await either({ make: async () => q.todo({ id: '2' })!, other: async () => q.todo({ id: '2' })! }, false)).text;
}
