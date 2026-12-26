/**
 * A GraphQL server that answers `@defer` in parts, behind a real streamed `Response` (a
 * `fetch` the client is given; no network): graphql-js 17.1's
 * `experimentalExecuteIncrementally` (the format with `pending`, `incremental` by `id` and
 * `completed`), its `legacyExecuteIncrementally` (parts by `path` and `label`), both over
 * `multipart/mixed`; the first over `text/event-stream` (`event-stream`: an event `next` per
 * payload and `complete` at the end, as a GraphQL over SSE server sends them); or a server
 * that never splits (`execute`: the deferred fields come with the rest).
 *
 * A part comes when its fields' resolvers settle: `server.hold` holds a todo's comments
 * until the test releases them, so the order of events is the test's, however busy the
 * machine is.
 */
import { Client, cacheExchange, fetchExchange, type Exchange } from '@urql/core';
import {
  Kind,
  buildSchema,
  execute,
  experimentalExecuteIncrementally,
  legacyExecuteIncrementally,
  parse,
  visit,
  type DocumentNode,
  type ExecutionResult,
} from 'graphql';

export const sdl = /* GraphQL */ `
  directive @defer(label: String, if: Boolean! = true) on FRAGMENT_SPREAD | INLINE_FRAGMENT

  type Comment {
    id: ID!
    body: String!
  }
  type Todo {
    id: ID!
    text: String!
    comments(first: Int): [Comment!]!
    """Nullable: a resolver that throws gives null and an error."""
    note: String
  }
  type User {
    id: ID!
    name: String!
    """The todos as a connection, \`first\` of them after the cursor \`after\` (a todo's id)."""
    todoPages(first: Int!, after: String): TodoConnection!
  }
  type TodoEdge {
    node: Todo!
    cursor: String!
  }
  type PageInfo {
    endCursor: String
    hasNextPage: Boolean!
    startCursor: String
    hasPreviousPage: Boolean!
  }
  type TodoConnection {
    edges: [TodoEdge!]!
    pageInfo: PageInfo!
  }
  type Query {
    todo(id: ID!): Todo
    todos: [Todo!]!
    """A page of the todos: \`limit\` of them from \`offset\`."""
    todoList(offset: Int!, limit: Int!): [Todo!]!
    todoPages(first: Int!, after: String): TodoConnection!
    """The todos read from their end: \`last\` of them before the cursor \`before\` (a todo's id), the newest last."""
    todoHistory(last: Int!, before: String): TodoConnection!
    viewer: User!
  }
  type Mutation {
    renameTodo(id: ID!, text: String!): Todo
    addComment(todo: ID!, body: String!): Todo
  }
`;

const schema = buildSchema(sdl);
/** graphql-js's `execute` refuses a schema that declares `@defer`: a server that never splits does not (it ignores the directive). */
const plainSchema = buildSchema(sdl.replace(/^\s*directive @defer.*$/m, ''));
/** And refuses `@defer` in a document: such a server ignores it, as if it were not there. */
const withoutDefer = (document: DocumentNode): DocumentNode =>
  visit(document, { [Kind.DIRECTIVE]: (node) => (node.name.value === 'defer' ? null : undefined) });

export type Format = 'incremental' | 'legacy' | 'event-stream' | 'single';

/** A promise and what releases it. */
export function gate<T = void>() {
  let release!: (value: T) => void;
  let fail!: (error: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => ((release = resolve), (fail = reject)));
  return { promise, release, fail };
}

interface Todo {
  id: string;
  text: string;
  comments: { id: string; body: string }[];
  note: string | null;
}

export function createDeferServer(options: { format?: Format } = {}) {
  const server = {
    format: (options.format ?? 'incremental') as Format,
    todos: [
      { id: 't1', text: 'first', comments: [{ id: 'c1', body: 'hello' }], note: 'n1' },
      {
        id: 't2',
        text: 'second',
        comments: [
          { id: 'c2', body: 'hi' },
          { id: 'c3', body: 'yo' },
        ],
        note: 'n2',
      },
    ] as Todo[],
    /** Every request: its operation name and variables, in order. */
    requests: [] as { operation: string; variables: Record<string, unknown> }[],
    /** The requests the client aborted (urql tore them down), by number. */
    aborted: [] as number[],
    /** Each payload sent, by request number (from 0), as the client receives it. */
    payloads: [] as unknown[][],
    /** What a todo's comments wait for before they resolve (a part that is late), by request number and todo. */
    hold: (_request: number, _todo: string): Promise<void> | undefined => undefined,
    /** A todo's comments fail (the part fails as a whole: `comments` is not nullable). */
    failComments: (_request: number, _todo: string): boolean => false,
    /** The message of comments that fail, by request number and todo. */
    commentsFailure: (_request: number, todo: string): string => `the comments of ${todo} failed`,
    /** A todo's note fails (a nullable field of a part: null and an error). */
    failNote: (_request: number, _todo: string): boolean => false,
    /** The whole response, computed when asked (the data as it is then), reaches the client once this settles: a late response. */
    late: (_request: number): Promise<void> | undefined => undefined,
    /** The response's stream ends after this many payloads, without `hasNext: false` (a connection cut). */
    cutAfter: (_request: number): number | undefined => undefined,
    /** A client behind urql's document cache (or the exchange given, or none). */
    client(cache: boolean | Exchange = true): Client {
      const exchanges = [...(cache === false ? [] : [cache === true ? cacheExchange : cache]), fetchExchange];
      return new Client({ url: 'http://localhost/graphql', exchanges, fetch: server.fetch, preferGetMethod: false });
    },
    fetch: async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const body = JSON.parse(String(init?.body)) as {
        query: string;
        operationName?: string;
        variables?: Record<string, unknown>;
      };
      const number = server.requests.push({ operation: body.operationName ?? '', variables: body.variables ?? {} }) - 1;
      const sent: unknown[] = (server.payloads[number] = []);
      init?.signal?.addEventListener('abort', () => server.aborted.push(number));
      const comments = (todo: Todo) => async () => {
        await server.hold(number, todo.id);
        if (server.failComments(number, todo.id)) throw new Error(server.commentsFailure(number, todo.id));
        return todo.comments;
      };
      const note = (todo: Todo) => () => {
        if (server.failNote(number, todo.id)) throw new Error(`the note of ${todo.id} failed`);
        return todo.note;
      };
      const resolved = (todo: Todo | undefined) => todo && { ...todo, comments: comments(todo), note: note(todo) };
      const todoPages = ({ first, after }: { first: number; after?: string | null }) => {
        const from = after ? server.todos.findIndex((todo) => todo.id === after) + 1 : 0;
        const page = server.todos.slice(from, from + first);
        return {
          edges: page.map((todo) => ({ node: resolved(todo), cursor: todo.id })),
          pageInfo: {
            endCursor: page.at(-1)?.id ?? null,
            hasNextPage: from + first < server.todos.length,
            startCursor: page[0]?.id ?? null,
            hasPreviousPage: from > 0,
          },
        };
      };
      const todoHistory = ({ last, before }: { last: number; before?: string | null }) => {
        const to = before ? server.todos.findIndex((todo) => todo.id === before) : server.todos.length;
        const from = Math.max(0, to - last);
        const page = server.todos.slice(from, to);
        return {
          edges: page.map((todo) => ({ node: resolved(todo), cursor: todo.id })),
          pageInfo: {
            startCursor: page[0]?.id ?? null,
            hasPreviousPage: from > 0,
            endCursor: page.at(-1)?.id ?? null,
            hasNextPage: to < server.todos.length,
          },
        };
      };
      const rootValue = {
        todo: ({ id }: { id: string }) => resolved(server.todos.find((todo) => todo.id === id)),
        todos: () => server.todos.map(resolved),
        todoList: ({ offset, limit }: { offset: number; limit: number }) =>
          server.todos.slice(offset, offset + limit).map(resolved),
        todoPages,
        todoHistory,
        viewer: () => ({ id: 'u1', name: 'me', todoPages }),
        renameTodo: ({ id, text }: { id: string; text: string }) => {
          const todo = server.todos.find((candidate) => candidate.id === id);
          if (todo) todo.text = text;
          return resolved(todo);
        },
        addComment: ({ todo: id, body: text }: { todo: string; body: string }) => {
          const todo = server.todos.find((candidate) => candidate.id === id);
          todo?.comments.push({ id: `c${Date.now()}`, body: text });
          return resolved(todo);
        },
      };
      const args = {
        schema,
        document: parse(body.query),
        rootValue,
        variableValues: body.variables,
        operationName: body.operationName,
      };
      if (server.format === 'single') {
        const result = await execute({ ...args, schema: plainSchema, document: withoutDefer(args.document) });
        sent.push(result);
        await server.late(number);
        return Response.json(result);
      }
      const run = server.format === 'legacy' ? legacyExecuteIncrementally : experimentalExecuteIncrementally;
      const result = await run(args as never);
      if (!('initialResult' in result)) {
        sent.push(result);
        await server.late(number);
        return Response.json(result as ExecutionResult);
      }
      const cut = server.cutAfter(number);
      const encoder = new TextEncoder();
      const events = server.format === 'event-stream';
      // The boundary right after each part, as servers write it: urql hands a part out once the boundary after it is in.
      const part = (payload: unknown) =>
        encoder.encode(
          events
            ? `event: next\ndata: ${JSON.stringify(payload)}\n\n`
            : `${sent.length === 1 ? '---' : ''}\r\nContent-Type: application/json; charset=utf-8\r\n\r\n${JSON.stringify(payload)}\r\n---`,
        );
      const stream = new ReadableStream<Uint8Array>({
        // Not awaited: a stream's reads wait for `start` to settle.
        start(controller) {
          const send = (payload: unknown) => {
            sent.push(payload);
            controller.enqueue(part(payload));
            return cut !== undefined && sent.length >= cut;
          };
          void (async () => {
            if (send(result.initialResult)) return controller.close();
            for await (const payload of result.subsequentResults as AsyncIterable<unknown>) {
              if (send(payload)) return controller.close();
            }
            controller.enqueue(encoder.encode(events ? 'event: complete\ndata:\n\n' : '--\r\n'));
            controller.close();
          })().catch((error: unknown) => controller.error(error)); // a throw ends the response with it, not never
        },
      });
      const type = events ? 'text/event-stream; charset=utf-8' : 'multipart/mixed; boundary="-"; deferSpec=20220824';
      await server.late(number);
      return new Response(stream, { headers: { 'Content-Type': type } });
    },
  };
  return server;
}
