// A GraphQL server that lives in the page, standing in for a real endpoint. It answers
// requests the way a server with a persisted operation store would.
import { buildSchema, graphql } from 'graphql';
import sdl from '../schema.graphql?raw';

const schema = buildSchema(sdl);

const users = [
  { __typename: 'User', id: 'u1', name: 'Ada', avatar: ({ size }: { size: number }) => `https://i.pravatar.cc/${size}?u=ada` },
  { __typename: 'User', id: 'u2', name: 'Grace', avatar: ({ size }: { size: number }) => `https://i.pravatar.cc/${size}?u=grace` },
];

const texts = ['Write the compiler', 'Wire up urql', 'Ship persisted operations', 'Delete the .graphql files', 'Take a nap'];

const todos = texts.map((text, index) => ({
  __typename: 'Todo',
  id: `t${index + 1}`,
  text,
  status: index % 2 ? 'DONE' : 'OPEN',
  author: users[index % users.length],
  comments: ({ first }: { first?: number }) =>
    [
      { __typename: 'Comment', id: `c${index}a`, body: 'Looks good', author: users[1] },
      { __typename: 'Comment', id: `c${index}b`, body: 'Ship it', author: users[0] },
    ].slice(0, first ?? undefined),
}));

const rootValue = {
  todos: ({ limit, status }: { limit?: number; status?: string }) =>
    todos.filter((todo) => !status || todo.status === status).slice(0, limit ?? undefined),
  search: ({ text }: { text: string }) => {
    const needle = text.toLowerCase();
    return [
      ...todos.filter((todo) => todo.text.toLowerCase().includes(needle)),
      ...users.filter((user) => user.name.toLowerCase().includes(needle)),
    ];
  },
  viewer: () => users[0],
};

let persisted: Record<string, string> = {};

/** Loads the manifest the compiler wrote, like a server would at startup. */
export function setPersistedOperations(manifest: Record<string, string>): void {
  persisted = manifest;
}

export const requests: { query?: string; documentId?: string; variables?: unknown }[] = [];

export const localFetch: typeof fetch = async (_input, init) => {
  const body = JSON.parse(String(init?.body));
  requests.push(body);
  const source = body.query ?? persisted[body.documentId];
  const result = source
    ? await graphql({ schema, source, rootValue, variableValues: body.variables })
    : { errors: [{ message: `Unknown persisted operation ${body.documentId}` }] };
  return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
};
