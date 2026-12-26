import { connect } from '../graphql'; import type { Client } from '@tactiql/runtime/react';

// A guard or an argument inside an api.query() callback that reads an object around the
// call: what it reads is copied when the call is made, so a change to the object while the
// request is in flight reaches neither the variables nor the read. Each function starts a
// call, changes the object, and returns what the read made of the response.

type Flags = { wide?: boolean; list: string[]; inner: { wide: boolean } };
const make = (): Flags => ({ list: [], inner: { wide: false } });
const change = (flags: Flags) => {
  flags.wide = true;
  flags.list.push('x');
  flags.inner.wide = true;
};

export function inTest(client: Client) {
  const api = connect(client);
  const flags = make();
  const promise = api.query((query) => query.todos({ limit: 1 }).map((todo) => ('wide' in flags ? todo.text : todo.id)));
  change(flags);
  return promise;
}

export function constKey(client: Client) {
  const api = connect(client);
  const flags = make();
  const key = 'wide' as const;
  const promise = api.query((query) => query.todos({ limit: 1 }).map((todo) => (flags[key] ? todo.text : todo.id)));
  change(flags);
  return promise;
}

export function parameterKey(client: Client, key: 'wide' = 'wide') {
  const api = connect(client);
  const flags = make();
  const promise = api.query((query) => query.todos({ limit: 1 }).map((todo) => (flags[key] ? todo.text : todo.id)));
  change(flags);
  return promise;
}

export function keyIn(client: Client, key: 'wide' = 'wide') {
  const api = connect(client);
  const flags = make();
  const promise = api.query((query) => query.todos({ limit: 1 }).map((todo) => (key in flags ? todo.text : todo.id)));
  change(flags);
  return promise;
}

export function inNested(client: Client) {
  const api = connect(client);
  const flags = { inner: {} as { wide?: boolean } };
  const promise = api.query((query) => query.todos({ limit: 1 }).map((todo) => ('wide' in flags.inner && flags.inner.wide !== undefined ? todo.text : todo.id)));
  flags.inner.wide = true;
  return promise;
}

export function optionalChain(client: Client) {
  const api = connect(client);
  const flags = { inner: undefined as { wide: boolean } | undefined };
  const promise = api.query((query) => query.todos({ limit: 1 }).map((todo) => (flags.inner?.wide ? todo.text : todo.id)));
  flags.inner = { wide: true };
  return promise;
}

// Used whole as well (Object.keys): not copied, so the guard is not hoisted and the field is fetched.
export function usedWhole(client: Client) {
  const api = connect(client);
  const flags = make();
  const promise = api.query((query) => query.todos({ limit: 1 }).map((todo) => [flags.inner.wide ? todo.text : todo.id, Object.keys(flags).length]));
  change(flags);
  return promise;
}

export function passedWhole(client: Client) {
  const api = connect(client);
  const flags = make();
  const count = (o: object) => Object.keys(o).length;
  const promise = api.query((query) => query.todos({ limit: 1 }).map((todo) => ['wide' in flags ? todo.text : todo.id, count(flags)]));
  change(flags);
  return promise;
}

// An argument: the development check reads the copy too.
export function inArgument(client: Client) {
  const api = connect(client);
  const flags = make();
  const sizes = [1];
  const promise = api.query((query) => query.todos({ limit: 'wide' in flags ? 3 : sizes[0] }).map((todo) => todo.id));
  change(flags);
  sizes[0] = 2;
  return promise;
}

// Tested and read inside: the copy says both.
export function testedInner(client: Client) {
  const api = connect(client);
  const flags = make();
  const promise = api.query((query) => query.todos({ limit: 1 }).map((todo) => (flags.inner && flags.inner.wide ? todo.text : todo.id)));
  change(flags);
  return promise;
}

// The object itself is handed on: what is inside it is read when the response is in, so the field is fetched.
export function handedOnByLet(client: Client) {
  const api = connect(client);
  const flags = make();
  const seen: object[] = [];
  const promise = api.query((query) => {
    let { inner } = flags;
    seen.push(inner);
    return query.todos({ limit: 1 }).map((todo) => (flags.inner.wide ? todo.text : todo.id));
  });
  change(flags);
  return promise;
}

// The same where the object is handed on in place, with no name of its own.
export function handedOnInPlace(client: Client) {
  const api = connect(client);
  const flags = make();
  const seen: object[] = [];
  const promise = api.query((query) => {
    seen.push(flags.inner);
    return query.todos({ limit: 1 }).map((todo) => (flags.inner.wide ? todo.text : todo.id));
  });
  change(flags);
  return promise;
}

// A variable around the call that the callback assigns, in each way there is: the assignment reaches it.
export function assignsAround(client: Client) {
  const api = connect(client);
  let plain = 0;
  let array = 0;
  let object = 0;
  let renamed = 0;
  let loop = 0;
  const done = api.query((query) => {
    const count = query.todos({ limit: 3 }).length;
    plain = count;
    [array] = [count];
    ({ object } = { object: count });
    ({ count: renamed = 0 } = { count });
    for (loop of [count]);
    return { count, seen: plain + array + object + renamed + loop };
  });
  return done.then(() => [plain, array, object, renamed, loop]);
}
