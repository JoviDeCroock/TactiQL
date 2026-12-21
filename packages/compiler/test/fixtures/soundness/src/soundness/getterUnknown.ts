import { startQuery } from '../graphql';

function text(get: () => any) { return get().text; }
function done(row: { get(): any }) { return row.get().done; }
function label(get: any) { return get().author?.name; }

export function Lost() {
  const todo = startQuery().todo({ id: '1' })!;
  const get: () => unknown = () => todo;
  const item: unknown = todo;
  const hidden: unknown = () => todo;
  function lookup(): unknown { return todo; }
  return [
    text(get),
    text(() => item),
    text(() => todo as unknown),
    text(lookup),
    done({ get: () => item }),
    label(hidden),
  ];
}

export function Scalar() {
  const todo = startQuery().todo({ id: '1' })!;
  const get: () => unknown = () => ({ text: todo.text });
  return text(get);
}

function nested(find: () => any) { return find().item.text; }
function list(rows: any[]) { return rows[1].text; }
function pair(rows: [unknown, any]) { return rows[1].done; }

export function Containers() {
  const todo = startQuery().todo({ id: '1' })!;
  const wrapper: unknown = { item: todo };
  const get: () => unknown = () => ({ item: todo });
  return [
    nested(get),
    nested(() => wrapper),
    list([1 as unknown, todo as unknown]),
    pair([1 as unknown, todo as unknown]),
    pair([todo as unknown, 1 as unknown]),
  ];
}

interface Factory<T> {
  (): T;
  tag: string;
}

export function Readers() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const get: Factory<typeof todo> = Object.assign(() => todo, { tag: 'latest' });
  const maybe: Factory<typeof todo | null> = get;
  const hidden: Factory<any> = get;
  return [maybe.tag, hidden().done];
}
