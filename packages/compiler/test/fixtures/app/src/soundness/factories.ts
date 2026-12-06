import { startQuery } from '../graphql';

// A generic function returns what it is given, functions included: what they return
// is read from the result too.
function pick<T>(fallback: T, make: () => T): T {
  return make();
}

export function Factory() {
  const q = startQuery();
  const make = () => q.todo({ id: '2' })!;
  return pick(q.todo({ id: '1' })!, make).text;
}

export function InlineFactory() {
  const q = startQuery();
  return pick(q.todo({ id: '1' })!, () => q.todo({ id: '3' })!).text;
}

function make() {
  return startQuery().todo({ id: '2' })!;
}

// A function declared in the module returns data of its own query.
export function DeclaredFactory() {
  const q = startQuery();
  return pick(q.todo({ id: '1' })!, make).text;
}

async function passAsync<T>(make: () => Promise<T>) {
  return await make();
}

// What an awaited callback returns is read from the result.
export async function AsyncFactory() {
  const q = startQuery();
  return (await passAsync(async () => q.todo({ id: '2' })!)).text;
}
