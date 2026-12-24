import { startQuery } from '../graphql';

// Each may return, or put somewhere else, what the compiler cannot follow to the connection it is given.
interface Listed<T> { readonly edges: readonly T[] }
const kept = new Map<string, unknown>();
function cachedEdges<T>(list: Listed<T>): readonly T[] {
  return (kept.get('a') as readonly T[] | undefined) ?? list.edges;
}
function switchedEdges<T>(list: Listed<T>, other: readonly T[]) {
  let edges = list.edges;
  if (other.length) edges = other;
  return edges;
}
function mappedEdges<T>(list: Listed<T>) {
  return list.edges.map((edge) => (edge ?? kept.get('b')) as T);
}
function defaultedEdges<T>({ edges = kept.get('c') as readonly T[] }: { readonly edges?: readonly T[] }) {
  return edges;
}
function extendedEdges<T>(list: Listed<T>): readonly T[] {
  const edges = [...list.edges];
  edges.push(kept.get('d') as T);
  return edges;
}
function edgesInto<T>(list: Listed<{ readonly node: T }>, into: T[]): T[] {
  for (const edge of list.edges) into.push(edge.node);
  return into;
}
function rememberedEdges<T>(list: Listed<T>) {
  kept.set('e', list.edges);
  return list.edges;
}
function writtenEdges<T>(list: Listed<T>) {
  console.log(JSON.stringify(list));
  return list.edges;
}

export function CachedEdges() {
  return cachedEdges(startQuery().todoPages({ first: 2 })).map((edge) => edge.node.text);
}
export function SwitchedEdges() {
  return switchedEdges(startQuery().todoPages({ first: 2 }), startQuery().todoPages({ first: 3 }).edges).map((edge) => edge.node.text);
}
export function MappedEdges() {
  return mappedEdges(startQuery().todoPages({ first: 2 })).map((edge) => edge.node.text);
}
export function DefaultedEdges() {
  return defaultedEdges(startQuery().todoPages({ first: 2 })).map((edge) => edge.node.text);
}
export function ExtendedEdges() {
  return extendedEdges(startQuery().todoPages({ first: 2 })).map((edge) => edge.node.text);
}
export function EdgesInto() {
  return edgesInto(startQuery().todoPages({ first: 2 }), [...startQuery().todos({ limit: 1 })]).map((todo) => todo.text);
}
export function RememberedEdges() {
  return rememberedEdges(startQuery().todoPages({ first: 2 })).map((edge) => edge.node.text);
}
export function WrittenEdges() {
  return writtenEdges(startQuery().todoPages({ first: 2 })).map((edge) => edge.node.text);
}
