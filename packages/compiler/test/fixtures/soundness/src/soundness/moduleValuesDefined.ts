import { connect, defineQuery, startPages, startQuery } from '../graphql'; import type { Client } from '@tactiql/runtime/react';
import * as settings from './moduleValues';
import defaults, { Config } from './moduleValues';

// Module values read inside a definition: in defineQuery(), api.query(), a feed's page function and an argument's default.
export const namespaced = defineQuery((query) => query.todos({ limit: 1 }).map((todo) => todo.author!.avatar({ size: settings.AVATAR.size })));
export const statics = defineQuery((query) => query.todos({ limit: 1 }).map((todo) => todo.author!.avatar({ size: Config.size })));
export const defaulted = defineQuery((query) => query.todos({ limit: 1 }).map((todo) => todo.author!.avatar({ size: defaults.size })));
export const argument = defineQuery((query, { size = Config.size }: { size?: number }) => query.todos({ limit: 1 }).map((todo) => todo.author!.avatar({ size })));
export function Defined() {
  return [startQuery(namespaced), startQuery(statics), startQuery(defaulted), startQuery(argument, {})];
}
export async function adhoc(client: Client) {
  const api = connect(client);
  return api.query((query) => query.todos({ limit: 1 }).map((todo) => [todo.author!.avatar({ size: settings.AVATAR.size }), todo.author!.avatar({ size: Config.size }), todo.author!.avatar({ size: defaults.size })]));
}
export function Feed() {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: Config.size - 46, after }).edges.map((edge) => edge.node),
    () => null,
  );
  return feed.pages.flat().map((todo) => [todo.text, todo.author!.avatar({ size: settings.AVATAR.size }), todo.author!.avatar({ size: defaults.size })]);
}
