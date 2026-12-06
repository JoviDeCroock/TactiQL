import { startQuery } from './graphql';

export function describeNode(id: string) {
  const query = startQuery();
  const node = query.node({ id });
  if (!node) return null;
  if (node.__typename === 'Todo') return node.text;
  if (node.__typename === 'User') return node.name;
  return node.id;
}

export function searchLabels(text: string) {
  const query = startQuery();
  return query.search({ text }).map((result) => {
    switch (result.__typename) {
      case 'Todo':
        return result.text;
      case 'User':
        return result.name;
    }
  });
}
