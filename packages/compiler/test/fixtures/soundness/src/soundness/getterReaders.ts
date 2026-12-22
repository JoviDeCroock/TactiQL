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

export function readBoxed(load: () => unknown) {
  const holder = { load };
  return (holder.load() as any).author?.name;
}

const reader = {
  read(load: () => unknown) {
    return (load() as any).author?.name;
  },
};
export const readAlias = reader.read;

export function readPicked(load: () => unknown) {
  return (load() as any).author?.name;
}

export class RowLoader {
  readonly reload: () => unknown;
  constructor(readonly load: () => unknown, reload: () => unknown) {
    this.reload = reload;
  }
  read() {
    const { reload } = this;
    return [(this.load() as any).author?.name, (reload() as any).author?.name];
  }
}

export function keep(load: () => unknown) {
  return { load };
}

export function readAssigned(load: () => unknown) {
  function first() {}
  first.row = load;
  const second = () => undefined;
  const alias = second;
  Object.assign(alias, { row: load });
  return [
    (first.row() as any).text,
    (second as any).row().text,
  ];
}
