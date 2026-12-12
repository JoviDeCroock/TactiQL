import { startMutation, startQuery } from './graphql';

// The list held in a const, as people write it: insert into the const that holds the nodes, remove from the
// nodes a destructuring took of the connection. The compiler follows each to its read.
export function LabelsLocal() {
  const query = startQuery();
  const mutation = startMutation();
  const repository = query.repository({ owner: 'octo', name: 'hello' });
  const issue = repository?.issue({ number: 1 });
  const all = repository?.labels({ first: 50 })?.nodes ?? [];
  if (!issue) return null;
  const labels = issue.labels({ first: 10 })?.nodes ?? [];
  const { nodes } = issue.labels({ first: 10 }) ?? { nodes: [] };
  return (
    <div>
      <ul id="labels">
        {labels.map((label) => label && (
          <li key={label.id} style={{ color: `#${label.color}` }}>
            {label.name}
            <button onClick={() => mutation.removeLabelsFromLabelable({ input: { labelableId: issue.id, labelIds: [label.id] } }, { remove: { from: nodes, value: label } })}>x</button>
          </li>
        ))}
      </ul>
      <ul id="all">
        {all.map((label) => label && (
          <li key={label.id}>
            <button style={{ color: `#${label.color}` }} onClick={() => mutation.addLabelsToLabelable({ input: { labelableId: issue.id, labelIds: [label.id] } }, { insert: { into: labels, value: label } })}>{label.name}</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
