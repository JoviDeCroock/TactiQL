import { startPages } from '../graphql';
import * as hooks from './pagesHooksSource';

// What keeps a feed's elements in a component keeps them through a hook's return, and
// through an object it returns next to functions: every form selects "text".

export function FlatInComponent() {
  const feed = startPages((query, offset = 0) => query.todos({ limit: 2, offset }), (page, offset) => (page.length === 2 ? offset + 2 : undefined));
  return (feed.pages.flat()).map((todo) => todo.text);
}

export function FlatFromHook() {
  return hooks.useFlat().map((todo) => todo.text);
}

export function FlatInObject() {
  const { items } = hooks.useFlatObject();
  return items.map((todo) => todo.text);
}

export function FlatMapInComponent() {
  const feed = startPages((query, offset = 0) => query.todos({ limit: 2, offset }), (page, offset) => (page.length === 2 ? offset + 2 : undefined));
  return (feed.pages.flatMap((page) => page.slice(0, 3))).map((todo) => todo.text);
}

export function FlatMapFromHook() {
  return hooks.useFlatMap().map((todo) => todo.text);
}

export function FlatMapInObject() {
  const { items } = hooks.useFlatMapObject();
  return items.map((todo) => todo.text);
}

export function FlatMapNestedInComponent() {
  const feed = startPages((query, offset = 0) => query.todos({ limit: 2, offset }), (page, offset) => (page.length === 2 ? offset + 2 : undefined));
  return (feed.pages.flatMap((page) => page.filter((todo) => todo.id !== "x").map((todo) => todo))).map((todo) => todo.text);
}

export function FlatMapNestedFromHook() {
  return hooks.useFlatMapNested().map((todo) => todo.text);
}

export function FlatMapNestedInObject() {
  const { items } = hooks.useFlatMapNestedObject();
  return items.map((todo) => todo.text);
}

export function MapInComponent() {
  const feed = startPages((query, offset = 0) => query.todos({ limit: 2, offset }), (page, offset) => (page.length === 2 ? offset + 2 : undefined));
  return (feed.pages.map((page) => page[0]!)).map((todo) => todo.text);
}

export function MapFromHook() {
  return hooks.useMap().map((todo) => todo.text);
}

export function MapInObject() {
  const { items } = hooks.useMapObject();
  return items.map((todo) => todo.text);
}

export function FilterInComponent() {
  const feed = startPages((query, offset = 0) => query.todos({ limit: 2, offset }), (page, offset) => (page.length === 2 ? offset + 2 : undefined));
  return (feed.pages.flat().filter((todo) => todo.id !== "x")).map((todo) => todo.text);
}

export function FilterFromHook() {
  return hooks.useFilter().map((todo) => todo.text);
}

export function FilterInObject() {
  const { items } = hooks.useFilterObject();
  return items.map((todo) => todo.text);
}

export function SliceInComponent() {
  const feed = startPages((query, offset = 0) => query.todos({ limit: 2, offset }), (page, offset) => (page.length === 2 ? offset + 2 : undefined));
  return (feed.pages.flat().slice(0, 3)).map((todo) => todo.text);
}

export function SliceFromHook() {
  return hooks.useSlice().map((todo) => todo.text);
}

export function SliceInObject() {
  const { items } = hooks.useSliceObject();
  return items.map((todo) => todo.text);
}

export function AtInComponent() {
  const feed = startPages((query, offset = 0) => query.todos({ limit: 2, offset }), (page, offset) => (page.length === 2 ? offset + 2 : undefined));
  return ([feed.pages.at(-1)![0]!]).map((todo) => todo.text);
}

export function AtFromHook() {
  return hooks.useAt().map((todo) => todo.text);
}

export function AtInObject() {
  const { items } = hooks.useAtObject();
  return items.map((todo) => todo.text);
}

export function SpreadInComponent() {
  const feed = startPages((query, offset = 0) => query.todos({ limit: 2, offset }), (page, offset) => (page.length === 2 ? offset + 2 : undefined));
  return ([...feed.pages.flat()]).map((todo) => todo.text);
}

export function SpreadFromHook() {
  return hooks.useSpread().map((todo) => todo.text);
}

export function SpreadInObject() {
  const { items } = hooks.useSpreadObject();
  return items.map((todo) => todo.text);
}
