import { startQuery } from './graphql';

// The page a GitHub issue shows, as an app writes it: its reactions, labels and timeline.
export function IssuePage({ id }: { id: string }) {
  const query = startQuery();
  const issue = query.issue({ id });
  if (!issue) return '-';
  const reactions = (issue.reactionGroups ?? []).map((group) => `${group.content}:${group.reactors({ first: 0 }).totalCount}:${group.viewerHasReacted ? 'mine' : '-'}`);
  const labels = (issue.labels({ first: 10 })?.nodes ?? []).map((label) => label?.name);
  const timeline = (issue.timelineItems({ first: 20 }).nodes ?? []).map((item) =>
    item?.__typename === 'IssueComment' ? `comment ${item.body}` : item?.__typename === 'LabeledEvent' ? `labeled ${item.label.name}` : '?');
  return `${issue.title} | ${reactions.join(',')} | ${labels.join(',')} | ${timeline.join(',')}`;
}
