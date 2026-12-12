import { startMutation, startQuery } from './graphql';

// An edge with a field of its own (StargazerEdge.starredAt): insert writes the node, and has nothing for it.
export function Stargazers() {
  const query = startQuery();
  const mutation = startMutation();
  const repository = query.repository({ owner: 'octo', name: 'hello' });
  const viewer = query.viewer;
  if (!repository) return null;
  const edges = repository.stargazers({ first: 5 }).edges ?? [];
  return (
    <div>
      <ul id="stargazers">{edges.map((edge) => edge && <li key={edge.node.id}>{edge.node.login} since {edge.starredAt}</li>)}</ul>
      <button onClick={() => mutation.addStar({ input: { starrableId: repository.id } }, { insert: { into: repository.stargazers({ first: 5 }).edges, value: viewer } })}>star</button>
    </div>
  );
}
