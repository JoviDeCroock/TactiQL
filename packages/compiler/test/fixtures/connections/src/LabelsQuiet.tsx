import { startMutation, startQuery } from './graphql';

// A label the repository has, put on the issue with refetch: false: the value is query data, the server's object
// already, so nothing in the result has to take its place, and no query is asked again (no TACTIQL1360).
export function LabelsQuiet() {
  const query = startQuery();
  const mutation = startMutation();
  const repository = query.repository({ owner: 'octo', name: 'hello' });
  const issue = repository?.issue({ number: 1 });
  const all = repository?.labels({ first: 50 })?.nodes ?? [];
  if (!issue) return null;
  const labels = issue.labels({ first: 10 })?.nodes ?? [];
  return (
    <div>
      <ul id="labels">
        {labels.map((label) => label && <li key={label.id}>{label.name}</li>)}
      </ul>
      <ul id="all">
        {all.map((label) => label && (
          <li key={label.id}>
            <button style={{ color: `#${label.color}` }} onClick={() => mutation.addLabelsToLabelable({ input: { labelableId: issue.id, labelIds: [label.id] } }, { insert: { into: issue.labels({ first: 10 })?.nodes, value: label }, refetch: false })}>{label.name}</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
