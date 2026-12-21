// A GraphQL server that lives in the page, standing in for a real one: two users, and a
// `viewer` that is whoever the request's token belongs to.
import { buildSchema, graphql } from 'graphql';
import sdl from '../schema.graphql?raw';

const schema = buildSchema(sdl);

interface User {
  id: string;
  name: string;
  notes: { id: string; text: string }[];
}

/** The users, by token. */
const users: Record<string, User> = {
  'alice-token': { id: 'u1', name: 'Alice', notes: [{ id: 'n1', text: 'Buy milk' }] },
  'bob-token': { id: 'u2', name: 'Bob', notes: [{ id: 'n2', text: 'Call mum' }] },
};

let nextNote = 3;

const rootValue = {
  viewer: (_args: unknown, { user }: { user: User }) => user,
  addNote: ({ text }: { text: string }, { user }: { user: User }) => {
    const problem = !text.trim() ? 'Write something first' : text.length > 80 ? 'At most 80 characters' : undefined;
    if (problem) return { note: null, userErrors: [{ field: 'text', message: problem }] };
    const note = { id: `n${nextNote++}`, text };
    user.notes.push(note);
    return { note, userErrors: [] };
  },
};

/** What each request was, and whose token it carried. */
export const requests: { user: string; operation: string }[] = [];

/** The notes a user has on the server now. */
export const notesOf = (name: string) => Object.values(users).find((user) => user.name === name)!.notes.map((note) => note.text);

let gate: Promise<void> | undefined;

/** Holds back every response until the returned function is called, like a slow network. */
export function holdResponses(): () => void {
  let release!: () => void;
  gate = new Promise((resolve) => (release = resolve));
  return () => {
    gate = undefined;
    release();
  };
}

export const localFetch: typeof fetch = async (_input, init) => {
  const body = JSON.parse(String(init?.body)) as { query: string; operationName: string; variables?: Record<string, unknown> };
  const token = new Headers(init?.headers).get('authorization')?.replace(/^Bearer /, '') ?? '';
  const user = users[token];
  if (import.meta.env.MODE === 'test') requests.push({ user: user?.name ?? 'nobody', operation: body.operationName });
  const result = user
    ? await graphql({ schema, source: body.query, rootValue, contextValue: { user }, variableValues: body.variables })
    : { errors: [{ message: 'Not signed in' }] };
  const held = gate;
  if (held) await held;
  return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
};
