import { startMutation } from './graphql';

// The calls of the GitHub shapes, their results unread, as a reaction bar, a label picker and a
// comment box make them.
export function Calls({ id }: { id: string }) {
  const mutation = startMutation();
  return {
    react: () => mutation.addReaction({ input: { subjectId: id, content: 'HEART' } }),
    label: () => mutation.addLabelsToLabelable({ input: { labelableId: id, labelIds: ['bug'] } }),
    comment: () => mutation.addComment({ input: { subjectId: id, body: 'second' } }),
    reactQuietly: () => mutation.addReaction({ input: { subjectId: id, content: 'THUMBS_UP' } }, { refetch: false }),
  };
}
