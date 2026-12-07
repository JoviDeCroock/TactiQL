import { signal } from '@preact/signals';
import { connect, defineQuery } from './graphql';
import { client } from './client';

const api = connect(client);

export const todoQuery = defineQuery((query, id: string) => query.todo({ id }));
export const listQuery = defineQuery((query, limit: number) => query.todos({ limit }));

export const selected = signal('1');
export const limit = signal(3);
export const current = api.live(todoQuery, selected);
export const list = api.live(listQuery, limit);
