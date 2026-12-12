import { startMutation, startQuery } from './graphql';

// A page that shows the count and pages by the edges' cursors beside the rows: the row changes both, which the
// client cannot write, so the list is asked again whatever refetch says (TACTIQL1363 where it says false).
export function LabelsCounted() {
  const query = startQuery();
  const mutation = startMutation();
  const repository = query.repository({ owner: 'octo', name: 'hello' });
  const issue = repository?.issue({ number: 2 });
  const all = repository?.labels({ first: 50 })?.nodes ?? [];
  if (!issue) return null;
  const connection = issue.labels({ first: 5 });
  const edges = connection?.edges ?? [];
  return (
    <div>
      <p id="count">{connection?.totalCount ?? 0} labels, after {edges.at(-1)?.cursor ?? 'none'}</p>
      <ul id="labels">
        {edges.map((edge) => edge?.node && (
          <li key={edge.node.id}>
            {edge.node.name}
            <button onClick={() => mutation.removeLabelsFromLabelable({ input: { labelableId: issue.id, labelIds: [edge.node!.id] } }, { remove: { from: issue.labels({ first: 5 })?.edges, value: edge.node! }, refetch: false })}>x</button>
          </li>
        ))}
      </ul>
      <ul id="all">
        {all.map((label) => label && (
          <li key={label.id}>
            <button onClick={() => mutation.addLabelsToLabelable({ input: { labelableId: issue.id, labelIds: [label.id] } }, { insert: { into: issue.labels({ first: 5 })?.edges, value: label, at: 'end' }, refetch: false })}>{label.name}</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
