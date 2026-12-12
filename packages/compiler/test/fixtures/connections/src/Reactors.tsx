import { startMutation, startQuery } from './graphql';

// A connection of an object with no key (ReactionGroup): nothing tells one group's reactors from another's.
export function Reactors() {
  const query = startQuery();
  const mutation = startMutation();
  const issue = query.repository({ owner: 'octo', name: 'hello' })?.issue({ number: 1 });
  const viewer = query.viewer;
  if (!issue) return null;
  return (
    <ul>
      {(issue.reactionGroups ?? []).map((group) => (
        <li key={group.content}>
          {group.content}: {(group.reactors({ first: 5 }).nodes ?? []).map((reactor) => reactor?.__typename === 'User' ? reactor.login : '').join(', ')}
          <button onClick={() => mutation.addReaction({ input: { subjectId: issue.id, content: group.content } }, { insert: { into: group.reactors({ first: 5 }).nodes, value: viewer } })}>+</button>
        </li>
      ))}
    </ul>
  );
}
