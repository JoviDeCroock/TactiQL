import { connect, defineQuery } from './graphql';
import { client } from './client';

export const todoQuery = defineQuery((query, id: string) => query.todo({ id }));

/** One todo, live, read outside any component (`api.live`). */
export const current = connect(client).live(todoQuery, 't1');

/** What it shows. */
export const shown = () => (current.data.value ? `${current.data.value.text}:${current.data.value.done ? 'x' : 'o'}` : '-');
