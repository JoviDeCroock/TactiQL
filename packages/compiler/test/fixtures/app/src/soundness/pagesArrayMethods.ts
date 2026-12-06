/** Reads of `feed.pages` through array methods that keep its pages select fields like reads of a query list. */
import { startPages, type Todo } from '../graphql';


export function Slice() {
  return startPages((query, offset = 0) => query.todos({ limit: 2, offset }), (page, offset) => (page.length === 2 ? offset + 2 : undefined)).pages.slice(1).flat().map((todo) => todo.text);
}

export function Filter() {
  return startPages((query, offset = 0) => query.todos({ limit: 2, offset }), (page, offset) => (page.length === 2 ? offset + 2 : undefined)).pages.filter((page) => page.length > 1).flat().map((todo) => todo.text);
}

export function At() {
  return startPages((query, offset = 0) => query.todos({ limit: 2, offset }), (page, offset) => (page.length === 2 ? offset + 2 : undefined)).pages.at(-1)!.map((todo) => todo.text);
}

export function ToReversed() {
  return startPages((query, offset = 0) => query.todos({ limit: 2, offset }), (page, offset) => (page.length === 2 ? offset + 2 : undefined)).pages.toReversed().flat().map((todo) => todo.text);
}

export function Concat() {
  const feed = startPages((query, offset = 0) => query.todos({ limit: 2, offset }), (page, offset) => (page.length === 2 ? offset + 2 : undefined));
  return feed.pages.concat(feed.pages).flat().map((todo) => todo.text);
}

export function SpreadArray() {
  return [...startPages((query, offset = 0) => query.todos({ limit: 2, offset }), (page, offset) => (page.length === 2 ? offset + 2 : undefined)).pages].flat().map((todo) => todo.text);
}

export function ForOf() {
  const texts: string[] = [];
  for (const page of startPages((query, offset = 0) => query.todos({ limit: 2, offset }), (page, offset) => (page.length === 2 ? offset + 2 : undefined)).pages) for (const todo of page) texts.push(todo.text);
  return texts;
}

export function ReduceSpread() {
  return startPages((query, offset = 0) => query.todos({ limit: 2, offset }), (page, offset) => (page.length === 2 ? offset + 2 : undefined)).pages.reduce<readonly Todo[]>((all, page) => [...all, ...page], []).map((todo) => todo.text);
}

export function ReduceConcat() {
  return startPages((query, offset = 0) => query.todos({ limit: 2, offset }), (page, offset) => (page.length === 2 ? offset + 2 : undefined)).pages.reduce((all: readonly Todo[], page) => all.concat(page), []).map((todo) => todo.text);
}

export function Find() {
  return startPages((query, offset = 0) => query.todos({ limit: 2, offset }), (page, offset) => (page.length === 2 ? offset + 2 : undefined)).pages.find((page) => page.length === 1)?.[0]?.text;
}

export function Entries() {
  return [...startPages((query, offset = 0) => query.todos({ limit: 2, offset }), (page, offset) => (page.length === 2 ? offset + 2 : undefined)).pages.entries()].map(([, page]) => page[0]!.text);
}
