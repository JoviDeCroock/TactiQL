import { pickedRow, queryLater, queryNested, queryPair, queryRow } from './getterSource';
import { compare, keep, readAlias, readAssigned, readBoxed, readCallback, readLater, readMember, readPicked, readRest, readResult, RowLoader } from './getterReaders';

function read(load: () => any) {
  return load().text;
}

async function after(load: () => Promise<any>) {
  return (await load()).author.name;
}

export function FromModule() {
  return [
    read(queryRow),
    read(queryRow.bind(null, 1)),
    readResult(queryRow.bind(null, 1)),
    readCallback(...[queryRow] as const),
    readRest(0, queryRow),
    readLater(queryLater),
    after(queryLater),
    compare(queryRow, queryPair),
    readBoxed(queryRow),
    readAlias(queryRow),
    readPicked.bind(null, pickedRow)(),
    new RowLoader(queryRow, queryRow).read(),
  ];
}

function show(load: () => { shown: any; other: unknown }) {
  return load().shown.text;
}

export function FromPair() {
  return [show(queryPair), readMember({ load: queryNested })];
}

export function FromHolder() {
  const first = new RowLoader(queryRow, queryRow);
  const second = new RowLoader(() => ({ text: 'ready' }), queryRow);
  const { load } = first;
  return [
    (load() as any).text,
    (second.load() as any).text,
    (second.reload() as any).text,
    (keep(queryRow).load() as any).text,
    readAssigned(queryRow),
  ];
}
