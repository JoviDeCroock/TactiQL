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
  const { row } = first;
  const copied = { ...first };
  const { row: picked } = { ...first };
  const renamed = { load: first.row };
  const holder = { actions: {} as any };
  const key = 'row';
  holder.actions[key] = load;
  holder.actions.backup = holder.actions.row;
  holder.actions.row = holder.actions.backup;
  holder.actions.preview = () => ({ text: 'ready' });
  const lookup: string = 'row';
  const reader = {
    actions: {} as any,
    read() {
      this.actions.row = load;
      return this.actions.row().text;
    },
  };
  return [
    (first.row() as any).text,
    (second as any).row().text,
    (row() as any).text,
    (copied.row() as any).text,
    (picked() as any).text,
    (renamed.load() as any).text,
    holder.actions.backup().text,
    holder.actions[lookup]().text,
    holder.actions.preview().text,
    reader.read(),
  ];
}

export function readIndirect(load: () => unknown, { run = load }: { run?: () => unknown } = {}) {
  const box: any = {};
  box.run = load;
  return [
    (run() as any).text,
    [1].map(...[run] as const).map((row) => (row as any).text),
    Array.from([1], box.run).map((row) => (row as any).text),
    (([null] as unknown[]).reduce(load, null) as any).text,
    Promise.resolve().then(load).then((row) => (row as any).text),
    Promise.reject().then(undefined, load).then((row) => (row as any).text),
    [1].map(load).length,
    Promise.resolve().then(load).then((row) => row === null),
  ];
}

function untyped(load: () => any) {
  return load().text;
}

export function forward(load: () => unknown) {
  return untyped(load);
}
