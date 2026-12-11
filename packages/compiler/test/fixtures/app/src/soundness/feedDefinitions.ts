import { definePages, startPages } from '../graphql';

const SIZE = 2;

// A feed definition: the viewer only with the first page, when the argument asks for it.
export const todoFeed = definePages(
  (query, after: string | null = null, filter: { withViewer: boolean } = { withViewer: false }) => ({
    list: query.todoPages({ first: SIZE, after }),
    viewer: filter.withViewer && after === null ? query.viewer : null,
  }),
  (page) => (page.list.pageInfo.hasNextPage ? page.list.pageInfo.endCursor : undefined),
);

// A reader: what it reads of each page is fetched on every page.
export function DefinedFeed(withViewer: boolean, showDone: boolean) {
  const feed = startPages(todoFeed, { withViewer });
  return {
    items: feed.pages.flatMap((page) => page.list.edges.map((edge) => (showDone ? edge.node.done : edge.node.text))),
    viewer: feed.pages[0]?.viewer?.name ?? null,
    authors: feed.pages.flatMap((page) => page.list.edges).map((edge) => edge.node.author?.name),
  };
}
