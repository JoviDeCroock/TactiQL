import { startQuery, startSubscription, type Issue } from './graphql';

// Events into and out of the issue's labels: each added label goes in at the end, each removed one leaves
// that list only (the repository's list keeps it). The page reads no count, so nothing is warned.
export function LabelsLive() {
  const query = startQuery();
  const repository = query.repository({ owner: 'octo', name: 'hello' });
  const issue = repository?.issue({ number: 1 });
  const all = repository?.labels({ first: 50 })?.nodes ?? [];
  if (!issue) return null;
  return (
    <div>
      <IssueLabelsLive issue={issue} />
      <ul id="all">{all.map((label) => label && <li key={label.id} style={{ color: `#${label.color}` }}>{label.name}</li>)}</ul>
    </div>
  );
}

function IssueLabelsLive({ issue }: { issue: Issue }) {
  const subscription = startSubscription();
  subscription.labelAdded({ labelable: issue.id }, { insert: { into: issue.labels({ first: 10 })?.nodes, at: 'end' } });
  subscription.labelRemoved({ labelable: issue.id }, { remove: { from: issue.labels({ first: 10 })?.nodes } });
  const labels = issue.labels({ first: 10 })?.nodes ?? [];
  return <ul id="labels">{labels.map((label) => label && <li key={label.id} style={{ color: `#${label.color}` }}>{label.name}</li>)}</ul>;
}
