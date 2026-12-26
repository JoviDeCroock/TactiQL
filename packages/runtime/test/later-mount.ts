/**
 * The project of the later-mount tests: a todo app compiled by the tactiql compiler (one component per
 * case), and an in-process server that counts every request and runs subscriptions.
 */
import { buildSchema, execute, getOperationAST, parse, type ExecutionResult } from 'graphql';

export const SDL = `
enum CountryCode { CA US }
directive @inContext(country: CountryCode) on QUERY | MUTATION | SUBSCRIPTION
type User { id: ID! name: String! todoCount: Int! }
type Comment { id: ID! body: String! }
type Todo { id: ID! text: String! done: Boolean! author: User! comments: [Comment!]! }
type TodoEdge { cursor: String! node: Todo! }
type PageInfo { hasNextPage: Boolean! endCursor: String }
type TodoConnection { edges: [TodoEdge!]! pageInfo: PageInfo! }
type Query { todo(id: ID!): Todo todos: [Todo!]! viewer: User! feed(first: Int!, after: String): TodoConnection! }
type Mutation { toggle(id: ID!): Todo setAuthor(id: ID!, name: String!): Todo addTodo(text: String!): Todo! }
type Subscription { todoChanged(id: ID!): Todo }
`;
const schema = buildSchema(SDL);

export const CONFIG = {
  // The rows are about results that carry what a screen shows, and about those that do not.
  mutationResults: 'shared',
  operationDirectives: { inContext: ['country'] },
};

export const FILES: Record<string, string> = {
  'App.tsx': `import { connect, definePages, refetch, startMutation, startPages, startQuery, startSubscription, temporaryId } from './graphql';

export { connect };

export const handles: {
  toggle?: (id: string) => Promise<unknown>;
  toggleKeep?: (id: string) => Promise<unknown>;
  toggleUsers?: (id: string) => Promise<unknown>;
  togglePatched?: (id: string, count: number) => Promise<unknown>;
  toggleUS?: (id: string) => Promise<unknown>;
  setAuthor?: (id: string, name: string) => Promise<unknown>;
  add?: (text: string) => Promise<unknown>;
  more?: () => void;
  refetchById?: Record<string, () => Promise<unknown>>;
} = {};

/** A todo by id: its text, whether done, and its author's name. */
export function ById({ id }: { id: string }) {
  const query = startQuery();
  const todo = query.todo({ id });
  (handles.refetchById ??= {})[id] = () => refetch(query);
  return <p>{todo ? \`\${todo.id} \${todo.text} \${todo.done ? 'done' : 'open'} by \${todo.author.name}\` : 'none'};</p>;
}

/** Every todo, a list of the mutation's type. */
export function List() {
  const query = startQuery();
  const mutation = startMutation();
  handles.add = (text) => mutation.addTodo({ text }, { insert: { into: query.todos, value: { id: temporaryId(), text, done: false }, at: 'end' } });
  return <p>list: {query.todos.map((todo) => \`\${todo.id} \${todo.done ? 'done' : 'open'}\`).join(', ')};</p>;
}

/** A todo's comments: a field the toggle's result does not carry. */
export function Comments({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return <p>comments: {todo ? \`\${todo.id} \${todo.done ? 'done' : 'open'} \${todo.comments.map((comment) => comment.body).join('/')}\` : '-'};</p>;
}

/** The viewer: a User, with a count a patch writes. */
export function Viewer() {
  const viewer = startQuery().viewer;
  return <p>viewer: {viewer.name} {viewer.todoCount};</p>;
}

const feed = definePages(
  (query, after: string | null = null) => {
    const page = query.feed({ first: 2, after });
    return { items: page.edges.map((edge) => \`\${edge.node.id} \${edge.node.done ? 'done' : 'open'}\`), more: page.pageInfo.hasNextPage, end: page.pageInfo.endCursor };
  },
  (page) => (page.more ? page.end : null),
);

/** A feed whose items' done does not move them (stableUnder). */
export function Feed() {
  const pages = startPages(feed, { stableUnder: ['done'] });
  handles.more = () => pages.loadMore();
  return <p>feed: {pages.pages.flatMap((page) => page.items).join(', ')}{pages.hasMore ? ' (more)' : ''};</p>;
}

/** A subscription to a todo's changes. */
export function Watch({ id }: { id: string }) {
  const changed = startSubscription().todoChanged({ id });
  return <p>watch: {changed ? changed.text : 'waiting'};</p>;
}

/** The mutations, as a screen calls them. */
export function Mutator() {
  const mutation = startMutation();
  handles.toggle = (id) => mutation.toggle({ id }).then((todo) => todo?.done);
  handles.toggleKeep = (id) => mutation.toggle({ id }, { refetch: false }).then((todo) => todo?.done);
  handles.toggleUsers = (id) => mutation.toggle({ id }, { refetch: ['User'] }).then((todo) => todo?.done);
  handles.togglePatched = (id, count) => mutation.toggle({ id }, { patch: { __typename: 'User', id: 'u1', todoCount: count } }).then((todo) => todo?.done);
  handles.toggleUS = (id) => mutation.toggle({ id }, { directives: { inContext: { country: 'US' } } }).then((todo) => todo?.done);
  handles.setAuthor = (id, name) => mutation.setAuthor({ id, name }).then((todo) => todo?.author.name);
  return null;
}
`,
};

export type Handles = {
  toggle(id: string): Promise<unknown>;
  toggleKeep(id: string): Promise<unknown>;
  toggleUsers(id: string): Promise<unknown>;
  togglePatched(id: string, count: number): Promise<unknown>;
  toggleUS(id: string): Promise<unknown>;
  setAuthor(id: string, name: string): Promise<unknown>;
  add(text: string): Promise<unknown>;
  more(): void;
  /** `refetch()` of the ById of each id. */
  refetchById: Record<string, () => Promise<unknown>>;
};

/** One request the server received: the operation's name and its variables. */
export interface Sent {
  operation: string;
  variables: Record<string, unknown>;
}

/**
 * The server: its data, every request it received (subscriptions too), and a way to send a
 * subscription's event. `more` todos after the three (t4, t5, ...: Grace's, open).
 */
export function createServer(more = 0) {
  const users = new Map([
    ['u1', 'Ada'],
    ['u2', 'Grace'],
  ]);
  const todos = [
    { id: 't1', text: 'one', done: false, author: 'u1', comments: ['first'] },
    { id: 't2', text: 'two', done: false, author: 'u2', comments: [] as string[] },
    { id: 't3', text: 'three', done: false, author: 'u1', comments: [] as string[] },
    ...Array.from({ length: more }, (_, index) => ({
      id: `t${index + 4}`,
      text: `todo ${index + 4}`,
      done: false,
      author: 'u2',
      comments: [] as string[],
    })),
  ];
  let added = 0;
  /** A user, whose todoCount is how many of their todos are open: a toggle changes it, and its result does not carry it. */
  const user = (id: string) =>
    users.has(id)
      ? { id, name: users.get(id), todoCount: todos.filter((each) => each.author === id && !each.done).length }
      : undefined;
  const todo = (id: string) => {
    const found = todos.find((each) => each.id === id);
    return (
      found && {
        ...found,
        author: user(found.author),
        comments: found.comments.map((body, index) => ({ id: `${id}c${index}`, body })),
      }
    );
  };
  const rootValue = {
    todo: ({ id }: { id: string }) => todo(id) ?? null,
    todos: () => todos.map((each) => todo(each.id)),
    viewer: () => user('u1'),
    feed: ({ first, after }: { first: number; after?: string | null }) => {
      const start = after ? todos.findIndex((each) => each.id === after) + 1 : 0;
      const slice = todos.slice(start, start + first);
      return {
        edges: slice.map((each) => ({ cursor: each.id, node: todo(each.id) })),
        pageInfo: { hasNextPage: start + first < todos.length, endCursor: slice.at(-1)?.id ?? null },
      };
    },
    toggle: ({ id }: { id: string }) => {
      const found = todos.find((each) => each.id === id);
      if (!found || server.failToggle) throw new Error('Rejected');
      found.done = !found.done;
      return todo(id);
    },
    setAuthor: ({ id, name }: { id: string; name: string }) => {
      const found = todos.find((each) => each.id === id);
      if (!found) return null;
      users.set(`u-${name}`, name);
      found.author = `u-${name}`;
      return todo(id);
    },
    addTodo: ({ text }: { text: string }) => {
      const id = `n${++added}`;
      todos.push({ id, text, done: false, author: 'u1', comments: [] });
      return todo(id);
    },
  };
  const subscribers = new Set<{
    id: string;
    document: ReturnType<typeof parse>;
    variables: Record<string, unknown>;
    next(result: ExecutionResult): void;
  }>();
  const server = {
    requests: [] as Sent[],
    failToggle: false,
    /** The operations the server received from `from` on, in order. */
    since(from: number): string[] {
      return server.requests.slice(from).map((request) => request.operation);
    },
    fetch: async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
      const body = JSON.parse(String(init?.body)) as {
        query: string;
        operationName?: string;
        variables?: Record<string, unknown>;
      };
      const document = parse(body.query);
      const operation = getOperationAST(document, body.operationName);
      server.requests.push({ operation: operation?.name?.value ?? '', variables: body.variables ?? {} });
      await new Promise((resolve) => setTimeout(resolve, 2));
      const result = await execute({ schema, document, rootValue, variableValues: body.variables });
      return Response.json(JSON.parse(JSON.stringify(result)));
    },
    forwardSubscription: (request: { query?: string; variables?: Record<string, unknown> }) => ({
      subscribe(observer: { next(result: ExecutionResult): void; error(error: unknown): void; complete(): void }) {
        const document = parse(request.query!);
        const operation = getOperationAST(document);
        server.requests.push({ operation: operation?.name?.value ?? '', variables: request.variables ?? {} });
        const entry = {
          id: String(request.variables?.id),
          document,
          variables: request.variables ?? {},
          next: (result: ExecutionResult) => observer.next(result),
        };
        subscribers.add(entry);
        return { unsubscribe: () => void subscribers.delete(entry) };
      },
    }),
    /** Changes a todo's text on the server and sends the event to its subscribers. */
    async change(id: string, text: string) {
      todos.find((each) => each.id === id)!.text = text;
      for (const each of subscribers) {
        if (each.id !== id) continue;
        const result = await execute({
          schema,
          document: each.document,
          rootValue: { todoChanged: todo(id) },
          variableValues: each.variables,
        });
        each.next(JSON.parse(JSON.stringify(result)) as ExecutionResult);
      }
    },
  };
  return server;
}
