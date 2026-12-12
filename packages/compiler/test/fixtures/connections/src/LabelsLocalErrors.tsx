import { startMutation, startQuery } from './graphql';
import type { Label } from './graphql';

// Names that hold a list the compiler cannot follow to one read: a let (assigned again), a parameter,
// a read on no name, arguments that are no literals. Each is refused, naming its declaration.
export function LabelsLocalErrors({ first }: { first: number }) {
  const query = startQuery();
  const mutation = startMutation();
  const repository = query.repository({ owner: 'octo', name: 'hello' });
  const issue = repository?.issue({ number: 1 });
  if (!issue) return null;
  let shown = issue.labels({ first: 10 })?.nodes ?? [];
  if (first > 10) shown = issue.labels({ first: 20 })?.nodes ?? [];
  const deep = repository?.issue({ number: 1 })?.labels({ first: 10 })?.nodes ?? [];
  const sized = issue.labels({ first })?.nodes ?? [];
  const add = (list: readonly (Label | null)[], label: Label) =>
    mutation.addLabelsToLabelable({ input: { labelableId: issue.id, labelIds: [label.id] } }, { insert: { into: list, value: label } });
  return (
    <ul>
      {[...shown, ...deep, ...sized].map((label) => label && (
        <li key={label.id} style={{ color: `#${label.color}` }}>
          {label.name}
          <button onClick={() => mutation.addLabelsToLabelable({ input: { labelableId: issue.id, labelIds: [label.id] } }, { insert: { into: shown, value: label } })}>let</button>
          <button onClick={() => mutation.addLabelsToLabelable({ input: { labelableId: issue.id, labelIds: [label.id] } }, { insert: { into: deep, value: label } })}>deep</button>
          <button onClick={() => mutation.addLabelsToLabelable({ input: { labelableId: issue.id, labelIds: [label.id] } }, { insert: { into: sized, value: label } })}>sized</button>
          <button onClick={() => add(shown, label)}>parameter</button>
        </li>
      ))}
    </ul>
  );
}
