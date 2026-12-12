import { startMutation, startQuery } from './graphql';

// insert.edge without a field the list's edges are read with, with the edge's cursor, and not written as a literal.
export function StargazersEdgeErrors({ given }: { given: { starredAt: string } }) {
  const query = startQuery();
  const mutation = startMutation();
  const repository = query.repository({ owner: 'octo', name: 'hello' });
  const viewer = query.viewer;
  if (!repository) return null;
  return (
    <div>
      <p>{viewer.login}</p>
      <button onClick={() => mutation.addStar({ input: { starrableId: repository.id } }, { insert: { into: repository.stargazers({ first: 5 }).edges, value: viewer, edge: {} } })}>none</button>
      <button onClick={() => mutation.addStar({ input: { starrableId: repository.id } }, { insert: { into: repository.stargazers({ first: 5 }).edges, value: viewer, edge: { cursor: 'c', starredAt: '2026-12-12T09:00:00Z' } } })}>cursor</button>
      <button onClick={() => mutation.addStar({ input: { starrableId: repository.id } }, { insert: { into: repository.stargazers({ first: 5 }).edges, value: viewer, edge: given } })}>given</button>
    </div>
  );
}
