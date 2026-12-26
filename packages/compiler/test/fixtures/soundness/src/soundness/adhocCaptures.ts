import { connect } from '../graphql'; import type { Client } from '@tactiql/runtime/react';

// Two calls in flight at once: each reads the values around it as of its own call. Each
// function starts a call, changes what the callback captures, starts another, and returns
// both: the first must count and report 1, the second 2. The value sent (`size`) is
// captured apart from the one each case reads another way (`limit`).

type Settings = { limit: number; nested: { limit: number }; 'max-limit': number };

export function localCopy(client: Client) {
  const api = connect(client);
  let size = 1;
  let limit = 1;
  const call = () => api.query((query) => {
    const requested = limit;
    return { count: query.todos({ limit: size }).length, requested };
  });
  const first = call();
  size = 2;
  limit = 2;
  return [first, call()];
}

export function defaultValue(client: Client) {
  const api = connect(client);
  let size = 1;
  let limit = 1;
  const call = () => api.query((query) => {
    const { requested = limit } = {} as { requested?: number };
    return { count: query.todos({ limit: size }).length, requested };
  });
  const first = call();
  size = 2;
  limit = 2;
  return [first, call()];
}

export function shorthand(client: Client) {
  const api = connect(client);
  let size = 1;
  let limit = 1;
  const call = () => api.query((query) => {
    const made = { limit };
    return { count: query.todos({ limit: size }).length, requested: made.limit };
  });
  const first = call();
  size = 2;
  limit = 2;
  return [first, call()];
}

export function spread(client: Client) {
  const api = connect(client);
  let size = 1;
  let limits = [1];
  const call = () => api.query((query) => ({ count: query.todos({ limit: size }).length, requested: [...limits][0] }));
  const first = call();
  size = 2;
  limits = [2];
  return [first, call()];
}

export function template(client: Client) {
  const api = connect(client);
  let size = 1;
  let limit = 1;
  const call = () => api.query((query) => ({ count: query.todos({ limit: size }).length, requested: Number(`${limit}`) }));
  const first = call();
  size = 2;
  limit = 2;
  return [first, call()];
}

export function computedKey(client: Client) {
  const api = connect(client);
  let size = 1;
  let key = 'a';
  let limit = 1;
  const call = () => api.query((query) => {
    const made: Record<string, number> = { [key]: limit };
    return { count: query.todos({ limit: size }).length, requested: made.a ?? made.b };
  });
  const first = call();
  size = 2;
  key = 'b';
  limit = 2;
  return [first, call()];
}

export function callArgument(client: Client) {
  const api = connect(client);
  let size = 1;
  let limit = 1;
  const call = () => api.query((query) => ({ count: query.todos({ limit: size }).length, requested: Math.max(limit, 0) }));
  const first = call();
  size = 2;
  limit = 2;
  return [first, call()];
}

export function typeofOperand(client: Client) {
  const api = connect(client);
  let size = 1;
  let limit: number | string = 1;
  const call = () => api.query((query) => ({ count: query.todos({ limit: size }).length, requested: typeof limit === 'number' ? 1 : 2 }));
  const first = call();
  size = 2;
  limit = '2';
  return [first, call()];
}

export function destructured(client: Client, settings: Settings) {
  const api = connect(client);
  const call = () => api.query((query) => {
    const { limit: requested, nested: { limit: deep } } = settings;
    return { count: query.todos({ limit: settings.nested.limit }).length, requested: Math.min(requested, deep) };
  });
  const first = call();
  settings.limit = 2;
  settings.nested.limit = 2;
  return [first, call()];
}

export function optionalProperty(client: Client, settings: Settings | undefined) {
  const api = connect(client);
  const call = () => api.query((query) => ({
    count: query.todos({ limit: settings?.limit ?? 1 }).length,
    requested: settings?.limit ?? 1,
  }));
  const first = call();
  if (settings) settings.limit = 2;
  return [first, call()];
}

export function optionalNested(client: Client, settings: Settings | undefined) {
  const api = connect(client);
  const call = () => api.query((query) => ({
    count: query.todos({ limit: settings?.nested.limit ?? 1 }).length,
    requested: settings?.nested?.limit,
  }));
  const first = call();
  if (settings) settings.nested.limit = 2;
  return [first, call()];
}

export function constantElement(client: Client, settings: Settings) {
  const api = connect(client);
  const call = () => api.query((query) => ({
    count: query.todos({ limit: settings['limit'] }).length,
    requested: settings['max-limit'],
  }));
  const first = call();
  settings.limit = 2;
  settings['max-limit'] = 2;
  return [first, call()];
}

export function wrapped(client: Client, settings: Settings | undefined) {
  const api = connect(client);
  const call = () => api.query((query) => ({
    count: query.todos({ limit: settings!.limit }).length,
    requested: (settings as Settings).nested.limit + ((settings)!.limit - (settings satisfies Settings | undefined)!.limit),
  }));
  const first = call();
  settings!.limit = 2;
  settings!.nested.limit = 2;
  return [first, call()];
}

// Locals of the callback destructured or read from a captured object, as arguments.
export function destructuredArgument(client: Client, settings: Settings) {
  const api = connect(client);
  const call = () => api.query((query) => {
    const { nested: { limit } } = settings;
    return { count: query.todos({ limit }).length, requested: limit };
  });
  const first = call();
  settings.nested.limit = 2;
  return [first, call()];
}

export function destructuredMember(client: Client, settings: Settings) {
  const api = connect(client);
  const call = () => api.query((query) => {
    const { limit } = settings.nested;
    return { count: query.todos({ limit }).length, requested: limit };
  });
  const first = call();
  settings.nested.limit = 2;
  return [first, call()];
}

export function destructuredThenRead(client: Client, settings: Settings) {
  const api = connect(client);
  const call = () => api.query((query) => {
    const { nested } = settings;
    return { count: query.todos({ limit: nested.limit }).length, requested: nested.limit };
  });
  const first = call();
  settings.nested.limit = 2;
  return [first, call()];
}

export function readIntoLocal(client: Client, settings: Settings) {
  const api = connect(client);
  const call = () => api.query((query) => {
    const size = settings.limit;
    return { count: query.todos({ limit: size }).length, requested: size };
  });
  const first = call();
  settings.limit = 2;
  return [first, call()];
}

// The object handed on by `let`, a default, `??` or a test of it: copied as far as it is read, as a `const` is.
export function letThenRead(client: Client, settings: Settings) {
  const api = connect(client);
  const call = () => api.query((query) => {
    let { nested } = settings;
    return { count: query.todos({ limit: settings.nested.limit }).length, requested: nested.limit };
  });
  const first = call();
  settings.nested.limit = 2;
  return [first, call()];
}

export function letAssignedAgain(client: Client, settings: Settings) {
  const api = connect(client);
  const call = () => api.query((query) => {
    let { nested } = settings;
    if (!nested) nested = { limit: 5 };
    return { count: query.todos({ limit: settings.nested.limit }).length, requested: nested.limit };
  });
  const first = call();
  settings.nested.limit = 2;
  return [first, call()];
}

export function defaultThenRead(client: Client, settings: Settings) {
  const api = connect(client);
  const call = () => api.query((query) => {
    const { nested = { limit: 5 } } = settings;
    return { count: query.todos({ limit: settings.nested.limit }).length, requested: nested.limit };
  });
  const first = call();
  settings.nested.limit = 2;
  return [first, call()];
}

export function nullishThenRead(client: Client, settings: Settings) {
  const api = connect(client);
  const call = () => api.query((query) => {
    const nested = settings.nested ?? { limit: 5 };
    return { count: query.todos({ limit: settings.nested.limit }).length, requested: nested.limit };
  });
  const first = call();
  settings.nested.limit = 2;
  return [first, call()];
}

export function testedThenRead(client: Client, settings: Settings) {
  const api = connect(client);
  const call = () => api.query((query) => {
    const { nested } = settings;
    return { count: query.todos({ limit: settings.nested.limit }).length, requested: nested ? nested.limit : 0 };
  });
  const first = call();
  settings.nested.limit = 2;
  return [first, call()];
}
