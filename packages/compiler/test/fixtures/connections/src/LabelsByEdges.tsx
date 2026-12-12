import { startMutation, startQuery, temporaryId } from './graphql';

// The connection's edges, nullable, with nullable items and a nullable node.
// A label the repository has goes in as query data (value: label); a new one as a literal.
export function LabelsByEdges() {
  const query = startQuery();
  const mutation = startMutation();
  const repository = query.repository({ owner: 'octo', name: 'hello' });
  const issue = repository?.issue({ number: 1 });
  const all = repository?.labels({ first: 50 })?.nodes ?? [];
  if (!repository || !issue) return null;
  const labels = (issue.labels({ first: 10 })?.edges ?? []).map((edge) => edge?.node);
  const create = (name: string) =>
    mutation.createLabel({ input: { repositoryId: repository.id, name, color: 'ededed' } }, { insert: { into: issue.labels({ first: 10 })?.edges, value: { id: temporaryId(), name, color: 'ededed' } } });
  return (
    <div>
      <ul id="labels">
        {labels.map((label) => label && (
          <li key={label.id} style={{ color: `#${label.color}` }}>
            {label.name}
            <button onClick={() => mutation.removeLabelsFromLabelable({ input: { labelableId: issue.id, labelIds: [label.id] } }, { remove: { from: issue.labels({ first: 10 })?.edges, value: label } })}>x</button>
          </li>
        ))}
      </ul>
      <ul id="all">
        {all.map((label) => label && (
          <li key={label.id}>
            <button style={{ color: `#${label.color}` }} onClick={() => mutation.addLabelsToLabelable({ input: { labelableId: issue.id, labelIds: [label.id] } }, { insert: { into: issue.labels({ first: 10 })?.edges, value: label } })}>{label.name}</button>
          </li>
        ))}
      </ul>
      <button id="create" onClick={() => create('new')}>new</button>
    </div>
  );
}
