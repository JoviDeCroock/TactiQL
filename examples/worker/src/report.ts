// A report computed outside any component: in a Worker, a script or a server.
import type { Client } from '@urql/core';
import { connect } from './graphql.ts';
import { todosByStatus, viewer } from './queries.ts';

export interface Summary {
  viewer: string;
  total: number;
  open: string[];
  byAuthor: Record<string, number>;
  added: string;
  openAfterAdding: number;
}

/** Pages through every todo, adds one and reports what changed. */
export async function report(client: Client, pageSize = 2): Promise<Summary> {
  const api = connect(client);
  // Started at once; the fetch below finds it in the cache.
  void api.preload(viewer);

  // An ad-hoc query per page: `offset` and `pageSize` are variables, evaluated at each call.
  const byAuthor: Record<string, number> = {};
  let total = 0;
  for (let offset = 0; ; offset += pageSize) {
    const page = await api.query((query) => query.todos({ limit: pageSize, offset }));
    for (const todo of page) byAuthor[todo.author.name] = (byAuthor[todo.author.name] ?? 0) + 1;
    total += page.length;
    if (page.length < pageSize) break;
  }

  const open = await api.fetch(todosByStatus, 'OPEN');
  const me = await api.fetch(viewer, { requestPolicy: 'cache-first' });

  // Watch the open todos while one is added: the mutation's result refetches the query.
  let openAfterAdding = open.length;
  let grew!: () => void;
  const refreshed = new Promise<void>((resolve) => (grew = resolve));
  const stop = api.watch(todosByStatus, 'OPEN', (state) => {
    if (!state.data) return;
    openAfterAdding = state.data.length;
    if (openAfterAdding > open.length) grew();
  });

  // The first todo added from now on; leaving the loop unsubscribes.
  const added = (async () => {
    for await (const todo of api.subscription.todoAdded()) return `${todo.text} (${todo.author.name})`;
    return '';
  })();
  // The in-process server starts listening within this tick; a real one would need a signal.
  await new Promise((resolve) => setTimeout(resolve, 10));
  await api.mutation.addTodo({ text: `Report for ${me.name}` });
  const event = await added;
  await refreshed;
  stop();

  return { viewer: me.name, total, open: open.map((todo) => todo.text), byAuthor, added: event, openAfterAdding };
}
