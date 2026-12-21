import { startQuery, type Todo } from '../graphql';
import { queryLater, queryNested, queryPair, queryRow } from './getterSource';
import { compare, readCallback, readLater, readMember, readRest, readResult } from './getterReaders';

export function Typed() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const get: () => Todo = () => todo;
  return get().text;
}

export function Compared() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const get: () => unknown = () => todo;
  return typeof get() === 'object' && get() === todo;
}

export function Loose() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  function get(): unknown { return todo; }
  const value = get() as { row?: string; text?: any };
  return value.text;
}

export function Alias() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const row: { get: () => unknown } = { get: () => todo };
  const lookup = row.get;
  return (lookup() as Todo).text;
}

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
  ];
}

function show(load: () => { shown: any; other: unknown }) {
  return load().shown.text;
}

export function FromPair() {
  return [show(queryPair), readMember({ load: queryNested })];
}
