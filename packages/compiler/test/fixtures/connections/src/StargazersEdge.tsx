import { startMutation, startQuery } from './graphql';

// An edge with a field of its own (StargazerEdge.starredAt), given with the insert: the row shows at once,
// its edge with the starredAt the insert gives and its neighbour's cursor.
export function StargazersEdge() {
  const query = startQuery();
  const mutation = startMutation();
  const repository = query.repository({ owner: 'octo', name: 'hello' });
  const viewer = query.viewer;
  if (!repository) return null;
  const edges = repository.stargazers({ first: 5 }).edges ?? [];
  const star = () =>
    mutation.addStar({ input: { starrableId: repository.id } }, { insert: { into: repository.stargazers({ first: 5 }).edges, value: viewer, edge: { starredAt: '2026-12-12T09:00:00Z' } } });
  return (
    <div>
      <p id="viewer">{viewer.login}</p>
      <ul id="labels">{edges.map((edge) => edge && <li key={edge.node.id}>{`${edge.node.login} since ${edge.starredAt}`}</li>)}</ul>
      <button id="star" onClick={star}>star</button>
    </div>
  );
}
