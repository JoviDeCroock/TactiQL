import { startPages } from '../graphql';

// Hooks that own a feed and return its elements, transformed (see pagesHooks.ts).

function useFeed() {
  return startPages((query, offset = 0) => query.todos({ limit: 2, offset }), (page, offset) => (page.length === 2 ? offset + 2 : undefined));
}

export function useFlat() {
  const feed = useFeed();
  return feed.pages.flat();
}

export function useFlatObject() {
  const feed = useFeed();
  return { items: feed.pages.flat(), more: () => feed.loadMore() };
}

export function useFlatMap() {
  const feed = useFeed();
  return feed.pages.flatMap((page) => page.slice(0, 3));
}

export function useFlatMapObject() {
  const feed = useFeed();
  return { items: feed.pages.flatMap((page) => page.slice(0, 3)), more: () => feed.loadMore() };
}

export function useFlatMapNested() {
  const feed = useFeed();
  return feed.pages.flatMap((page) => page.filter((todo) => todo.id !== "x").map((todo) => todo));
}

export function useFlatMapNestedObject() {
  const feed = useFeed();
  return { items: feed.pages.flatMap((page) => page.filter((todo) => todo.id !== "x").map((todo) => todo)), more: () => feed.loadMore() };
}

export function useMap() {
  const feed = useFeed();
  return feed.pages.map((page) => page[0]!);
}

export function useMapObject() {
  const feed = useFeed();
  return { items: feed.pages.map((page) => page[0]!), more: () => feed.loadMore() };
}

export function useFilter() {
  const feed = useFeed();
  return feed.pages.flat().filter((todo) => todo.id !== "x");
}

export function useFilterObject() {
  const feed = useFeed();
  return { items: feed.pages.flat().filter((todo) => todo.id !== "x"), more: () => feed.loadMore() };
}

export function useSlice() {
  const feed = useFeed();
  return feed.pages.flat().slice(0, 3);
}

export function useSliceObject() {
  const feed = useFeed();
  return { items: feed.pages.flat().slice(0, 3), more: () => feed.loadMore() };
}

export function useAt() {
  const feed = useFeed();
  return [feed.pages.at(-1)![0]!];
}

export function useAtObject() {
  const feed = useFeed();
  return { items: [feed.pages.at(-1)![0]!], more: () => feed.loadMore() };
}

export function useSpread() {
  const feed = useFeed();
  return [...feed.pages.flat()];
}

export function useSpreadObject() {
  const feed = useFeed();
  return { items: [...feed.pages.flat()], more: () => feed.loadMore() };
}
