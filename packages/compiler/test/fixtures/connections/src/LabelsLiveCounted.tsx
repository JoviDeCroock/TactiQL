import { startQuery, startSubscription, type Issue } from './graphql';

// A page that shows the count beside the rows events change: an event asks nothing, so the count stays the one
// from before the events (TACTIQL1364), unless refetch asks the list on each event (LabelsLiveRefetched).
export function LabelsLiveCounted() {
  const query = startQuery();
  const issue = query.repository({ owner: 'octo', name: 'hello' })?.issue({ number: 2 });
  if (!issue) return null;
  return <CountedLabels issue={issue} />;
}

function CountedLabels({ issue }: { issue: Issue }) {
  const subscription = startSubscription();
  subscription.labelAdded({ labelable: issue.id }, { insert: { into: issue.labels({ first: 20 })?.nodes, at: 'end' } });
  subscription.labelRemoved({ labelable: issue.id }, { remove: { from: issue.labels({ first: 20 })?.nodes } });
  const connection = issue.labels({ first: 20 });
  return (
    <div>
      <p id="count">{connection?.totalCount ?? 0} labels</p>
      <ul id="labels">{(connection?.nodes ?? []).map((label) => label && <li key={label.id}>{label.name}</li>)}</ul>
    </div>
  );
}

export function LabelsLiveRefetched() {
  const query = startQuery();
  const issue = query.repository({ owner: 'octo', name: 'hello' })?.issue({ number: 2 });
  if (!issue) return null;
  return <RefetchedLabels issue={issue} />;
}

function RefetchedLabels({ issue }: { issue: Issue }) {
  const subscription = startSubscription();
  subscription.labelAdded({ labelable: issue.id }, { insert: { into: issue.labels({ first: 20 })?.nodes, at: 'end' }, refetch: ['Label'] });
  const connection = issue.labels({ first: 20 });
  return (
    <div>
      <p id="count">{connection?.totalCount ?? 0} labels</p>
      <ul id="labels">{(connection?.nodes ?? []).map((label) => label && <li key={label.id}>{label.name}</li>)}</ul>
    </div>
  );
}
