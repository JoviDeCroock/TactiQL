import { startMutation, startQuery } from './graphql';

// Query data as the value whose own query does not select what the list's rows read (color): reported.
export function LabelsData() {
  const query = startQuery();
  const mutation = startMutation();
  const repository = query.repository({ owner: 'octo', name: 'hello' });
  const issue = repository?.issue({ number: 3 });
  const names = repository?.labels({ first: 20, query: 'bug' })?.nodes ?? [];
  if (!issue) return null;
  return (
    <div>
      <ul id="labels">{(issue.labels({ first: 10 })?.nodes ?? []).map((label) => label && <li key={label.id} style={{ color: `#${label.color}` }}>{label.name}</li>)}</ul>
      <ul id="names">
        {names.map((label) => label && (
          <li key={label.id}>
            <button onClick={() => mutation.addLabelsToLabelable({ input: { labelableId: issue.id, labelIds: [label.id] } }, { insert: { into: issue.labels({ first: 10 })?.nodes, value: label } })}>{label.name}</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
