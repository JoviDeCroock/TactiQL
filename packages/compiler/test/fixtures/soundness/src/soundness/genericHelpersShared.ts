// Generic helpers kept in a module of their own, as most apps keep `pluck` in a utils file.
export function pluckShared<T, K extends keyof T>(items: readonly T[], key: K): T[K][] {
  return items.map((item) => item[key]);
}
// One helper handing the list to another, with the key it is given.
export function pluckTwice<T, K extends keyof T>(items: readonly T[], key: K): T[K][] {
  return pluckShared(items, key);
}
