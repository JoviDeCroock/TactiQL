import { defineQuery, type Api } from './graphql';

/** The part shown at once: the todo's text. */
export const todoHeader = defineQuery((query, id: string) => query.todo({ id }));
/** The part that may come later: its comments, a query of its own. */
export const todoComments = defineQuery((query, id: string) => query.todo({ id })?.comments({ first: 20 }) ?? null);

/** Starts both requests together, before anything renders: on hover, on navigation, in a router's loader. */
export function preloadTodoPage(api: Api, id: string) {
  void api.preload(todoHeader, id);
  void api.preload(todoComments, id);
}
