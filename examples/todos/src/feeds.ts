import { definePages } from './graphql';

/**
 * Every todo, two at a time, by cursor. AllTodos reads it on screen, the App preloads its
 * first page when "Show all todos" is hovered, and report.ts reads every page outside React:
 * one operation, with what all three read.
 */
export const allTodos = definePages(
  (query, after: string | null = null) => query.todoPages({ first: 2, after }),
  (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
);
