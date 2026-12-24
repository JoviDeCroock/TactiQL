import { startQuery } from '../graphql';

// Helpers that take a connection, generic in what it holds: what they return is a member of what they are given.
interface Connection<T> { readonly edges: readonly { readonly node: T | null }[] }
function nodesOf<T>(connection: Connection<T> | null | undefined): T[] {
  return (connection?.edges ?? []).map((edge) => edge.node).filter((node): node is T => node != null);
}
function flatNodesOf<T>(connection: Connection<T>): T[] {
  return connection.edges.flatMap((edge) => (edge.node ? [edge.node] : []));
}
function pushedNodesOf<T>(connection: Connection<T>): T[] {
  const nodes: T[] = [];
  for (const edge of connection.edges) if (edge.node) nodes.push(edge.node);
  return nodes;
}
function edgesOf<T>({ edges }: { readonly edges: readonly T[] }) {
  return edges;
}
function secondOf<T>(connection: Connection<T>) {
  const [, second] = connection.edges;
  return second?.node;
}
function pageOf<T>(connection: Connection<T>) {
  return { items: nodesOf(connection), count: connection.edges.length };
}

export function HelpedNodes() {
  return nodesOf(startQuery().todoPages({ first: 2 })).map((todo) => todo.text);
}
export function HelpedFlatNodes() {
  return flatNodesOf(startQuery().todoPages({ first: 2 })).map((todo) => todo.author?.name);
}
export function HelpedPushedNodes() {
  return pushedNodesOf(startQuery().todoPages({ first: 2 })).map((todo) => todo.done);
}
export function HelpedEdges() {
  return edgesOf(startQuery().todoPages({ first: 2 })).map((edge) => edge.node.text);
}
export function HelpedSecond() {
  return secondOf(startQuery().todoPages({ first: 2 }))?.text;
}
export function HelpedPage() {
  const { items, count } = pageOf(startQuery().todoPages({ first: 2 }));
  return [items.map((todo) => todo.text), count];
}
