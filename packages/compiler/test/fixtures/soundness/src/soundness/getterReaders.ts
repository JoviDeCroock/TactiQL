export function readResult(load: () => unknown) {
  const result = load();
  return (result as any).author?.name;
}

export function readCallback(callback: unknown) {
  return (callback as any)().author?.name;
}

export function readMember({ load }: { load: () => { pair: { shown: unknown; other: unknown } } }) {
  const { pair: { shown } } = load();
  return (shown as any).author?.name;
}

export function readRest(...args: [number, () => unknown]) {
  return (args[1]() as any).author?.name;
}

export async function readLater(load: () => Promise<unknown>) {
  return ((await load()) as any).author?.name;
}

export function compare(load: () => unknown, pair: () => { shown: unknown; other: unknown }) {
  return typeof load() === 'object' && load() === load() && typeof pair().shown === 'object' && pair().other !== null;
}
