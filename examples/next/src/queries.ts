import { defineQuery } from './graphql';

/** One todo: the page awaits it, and its client components read it live. */
export const todoById = defineQuery((query, id: string) => query.todo({ id }));

/** A todo's comments, preloaded by the page for a client component. */
export const commentsOf = defineQuery((query, id: string) => query.todo({ id })?.comments({ first: 5 }) ?? []);

/** Open todos; the server takes a while for it (`slow`), so it streams in its own Suspense boundary. */
export const slowOpenTodos = defineQuery((query) => query.todos({ status: 'OPEN', limit: 3 }));

/** The home page's list. */
export const allTodos = defineQuery((query) => query.todos({ limit: 10 }));

/** Todos and people matching a text: a list of union members, which a client component narrows. */
export const searchFor = defineQuery((query, text: string) => query.search({ text }));
