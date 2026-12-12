import { startQuery } from './graphql';

// A reaction bar with a query of its own: only the issue's reaction groups.
export function ReactionBar({ id }: { id: string }) {
  const query = startQuery();
  const issue = query.issue({ id });
  if (!issue) return '-';
  return (issue.reactionGroups ?? []).map((group) => `${group.content}:${group.reactors({ first: 0 }).totalCount}:${group.viewerHasReacted ? 'mine' : '-'}`).join(',');
}
