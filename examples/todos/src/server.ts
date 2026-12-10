// A GraphQL server that lives in the page, standing in for a real endpoint. It answers
// requests the way a server with a persisted operation store would.
import { buildSchema, graphql, parse, subscribe, type ExecutionResult } from 'graphql';
import sdl from '../schema.graphql?raw';

const schema = buildSchema(sdl);

function createUser(id: string, name: string) {
  const user = {
    __typename: 'User',
    id,
    name,
    avatar: ({ size }: { size: number }) => `https://i.pravatar.cc/${size}?u=${name.toLowerCase()}`,
    // The presence service knows Ada; for Grace it is down: her status is null, with an error at its path.
    status: () => {
      if (name === 'Grace') throw new Error('The presence service is down');
      return 'Writing the compiler';
    },
    todoPages: ({ first, after }: { first: number; after?: string | null }): TodoPage =>
      pageOf(todos.filter((todo) => todo.author === user), first, after),
  };
  return user;
}

const users = [createUser('u1', 'Ada'), createUser('u2', 'Grace')];

const texts = ['Write the compiler', 'Wire up urql', 'Ship persisted operations', 'Delete the .graphql files', 'Take a nap'];

function createTodo(text: string, index: number, author = users[index % users.length]!) {
  return {
    __typename: 'Todo',
    id: `t${index + 1}`,
    text,
    status: index % 2 ? 'DONE' : 'OPEN',
    author,
    comments: ({ first }: { first?: number }) =>
      [
        { __typename: 'Comment', id: `c${index}a`, body: 'Looks good', author: users[1] },
        { __typename: 'Comment', id: `c${index}b`, body: 'Ship it', author: users[0] },
      ].slice(0, first ?? undefined),
  };
}

type Todo = ReturnType<typeof createTodo>;

const todos = texts.map((text, index) => createTodo(text, index));

interface TodoPage {
  edges: { cursor: string; node: Todo }[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

/** One page of a list of todos: the cursor is the id of the last todo of the page before. */
function pageOf(list: Todo[], first: number, after: string | null | undefined): TodoPage {
  const start = after ? list.findIndex((todo) => todo.id === after) + 1 : 0;
  const page = list.slice(start, start + first);
  return {
    edges: page.map((todo) => ({ cursor: todo.id, node: todo })),
    pageInfo: { hasNextPage: start + first < list.length, endCursor: page.at(-1)?.id ?? null },
  };
}
/** The index of the next todo, for its id: deleting one never frees an id. */
let created = todos.length;

/** Who is listening for new todos: one callback per running subscription. */
const listeners = new Set<(todo: Todo) => void>();

/** The event stream of one `todoAdded` subscription, as graphql-js expects it. */
function todoAddedEvents(): AsyncIterableIterator<{ todoAdded: Todo }> {
  const queued: Todo[] = [];
  let wake: ((result: IteratorResult<{ todoAdded: Todo }>) => void) | undefined;
  const listener = (todo: Todo) => {
    if (wake) wake({ value: { todoAdded: todo }, done: false });
    else queued.push(todo);
    wake = undefined;
  };
  listeners.add(listener);
  return {
    next: () =>
      queued.length
        ? Promise.resolve({ value: { todoAdded: queued.shift()! }, done: false })
        : new Promise((resolve) => (wake = resolve)),
    return: () => {
      listeners.delete(listener);
      wake?.({ value: undefined, done: true });
      return Promise.resolve({ value: undefined, done: true });
    },
    [Symbol.asyncIterator]() {
      return this;
    },
  };
}

const rootValue = {
  todos: ({ limit, offset, status }: { limit?: number; offset?: number; status?: string }) =>
    todos
      .filter((todo) => !status || todo.status === status)
      .slice(offset ?? 0, limit == null ? undefined : (offset ?? 0) + limit),
  todoPages: ({ first, after }: { first: number; after?: string | null }) => pageOf(todos, first, after),
  search: ({ text }: { text: string }) => {
    const needle = text.toLowerCase();
    return [
      ...todos.filter((todo) => todo.text.toLowerCase().includes(needle)),
      ...users.filter((user) => user.name.toLowerCase().includes(needle)),
    ];
  },
  todo: ({ id }: { id: string }) => todos.find((todo) => todo.id === id) ?? null,
  node: ({ id }: { id: string }) => todos.find((todo) => todo.id === id) ?? users.find((user) => user.id === id) ?? null,
  viewer: () => users[0],
  openCount: () => todos.filter((todo) => todo.status === 'OPEN').length,
  addTodo: ({ text }: { text: string }) => {
    const todo = createTodo(text, created++, users[0]);
    todo.status = 'OPEN';
    // The newest todo comes first.
    todos.unshift(todo);
    for (const listener of listeners) listener(todo);
    return todo;
  },
  toggleTodo: ({ id }: { id: string }) => {
    const todo = todos.find((candidate) => candidate.id === id);
    if (!todo) throw new Error(`No todo with id ${id}`);
    todo.status = todo.status === 'DONE' ? 'OPEN' : 'DONE';
    return todo;
  },
  markDone: ({ ids }: { ids: string[] }) => {
    const open = todos.filter((todo) => ids.includes(todo.id) && todo.status === 'OPEN');
    for (const todo of open) todo.status = 'DONE';
    return open.length > 0;
  },
  deleteTodo: ({ id }: { id: string }) => {
    const index = todos.findIndex((todo) => todo.id === id);
    if (index >= 0) todos.splice(index, 1);
    return index >= 0;
  },
  todoAdded: todoAddedEvents,
};

/** Changes a todo behind the app's back, as another client would: only a refetch shows it. */
export function renameTodo(id: string, text: string): void {
  todos.find((todo) => todo.id === id)!.text = text;
}

let persisted: Record<string, string> = {};

/** Loads the manifest the compiler wrote, like a server would at startup. */
export function setPersistedOperations(manifest: Record<string, string>): void {
  persisted = manifest;
}

export interface Request {
  query?: string;
  documentId?: string;
  variables?: Record<string, unknown>;
}

export const requests: Request[] = [];

/** Running subscriptions, so callers can wait until one is listening. */
export function subscriptionCount(): number {
  return listeners.size;
}

const unknownOperation = (request: Request): ExecutionResult => ({
  errors: [{ message: `Unknown persisted operation ${request.documentId}` }] as never,
});

let gate: Promise<void> | undefined;
let held = 0;

/** Holds back every response until the returned function is called, like a slow network. */
export function holdResponses(): () => void {
  let release!: () => void;
  gate = new Promise((resolve) => (release = resolve));
  return () => {
    gate = undefined;
    release();
  };
}

/** Responses that are ready but held back. */
export function heldResponses(): number {
  return held;
}

export const localFetch: typeof fetch = async (_input, init) => {
  const body: Request = JSON.parse(String(init?.body));
  requests.push(body);
  const source = body.query ?? persisted[body.documentId!];
  const result = source
    ? await graphql({ schema, source, rootValue, variableValues: body.variables })
    : unknownOperation(body);
  if (gate) {
    held++;
    await gate;
    held--;
  }
  return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
};

interface Sink {
  next(result: ExecutionResult): void;
  error(error: unknown): void;
  complete(): void;
}

/** The transport for urql's `subscriptionExchange`: runs graphql-js `subscribe` in the page. */
export function localSubscription(request: Request) {
  return {
    subscribe(sink: Sink) {
      requests.push(request);
      let stream: AsyncIterator<ExecutionResult> | undefined;
      let closed = false;
      (async () => {
        const source = request.query ?? persisted[request.documentId!];
        if (!source) return sink.next(unknownOperation(request));
        const result = await subscribe({ schema, document: parse(source), rootValue, variableValues: request.variables });
        if (!(Symbol.asyncIterator in result)) return sink.next(result);
        stream = result;
        if (closed) return void stream.return?.();
        for await (const event of result) sink.next(event);
      })().then(
        () => sink.complete(),
        (error) => sink.error(error),
      );
      return {
        unsubscribe() {
          closed = true;
          void stream?.return?.();
        },
      };
    },
  };
}
