/** Reads of structured pages (connections) through array methods that keep the pages. */
import { startPages } from '../graphql';

export function Slice() {
  const feed = startPages((query, after: string | null = null) => query.todoPages({ first: 2, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined));
  return feed.pages.slice(0).flatMap((page) => page.edges).map((edge) => edge.node.text);
}

export function Filter() {
  const feed = startPages((query, after: string | null = null) => query.todoPages({ first: 2, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined));
  return feed.pages.filter((page) => page.edges.length > 0).flatMap((page) => page.edges).map((edge) => edge.node.text);
}

export function At() {
  const feed = startPages((query, after: string | null = null) => query.todoPages({ first: 2, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined));
  return feed.pages.at(0)?.edges.map((edge) => edge.node.text);
}

export function ToReversed() {
  const feed = startPages((query, after: string | null = null) => query.todoPages({ first: 2, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined));
  return feed.pages.toReversed().flatMap((page) => page.edges).map((edge) => edge.node.text);
}

export function Concat() {
  const feed = startPages((query, after: string | null = null) => query.todoPages({ first: 2, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined));
  return feed.pages.concat(feed.pages).flatMap((page) => page.edges).map((edge) => edge.node.text);
}

export function SpreadArray() {
  const feed = startPages((query, after: string | null = null) => query.todoPages({ first: 2, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined));
  return [...feed.pages].flatMap((page) => page.edges).map((edge) => edge.node.text);
}

export function ForOf() {
  const feed = startPages((query, after: string | null = null) => query.todoPages({ first: 2, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined));
  const texts: string[] = [];
  for (const page of feed.pages) for (const edge of page.edges) texts.push(edge.node.text);
  return texts;
}

export function Find() {
  const feed = startPages((query, after: string | null = null) => query.todoPages({ first: 2, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined));
  return feed.pages.find((page) => page.edges.length > 0)?.edges[0]?.node.text;
}
