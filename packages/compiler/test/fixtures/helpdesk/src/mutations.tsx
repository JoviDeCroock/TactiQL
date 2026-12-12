import { startMutation } from './graphql';

// The mutations the help desk calls, for tactiql print.
export function Actions({ id }: { id: string }) {
  const mutation = startMutation();
  const wrapped = () => mutation.setStatusPayload({ id, status: 'CLOSED' });
  const assign = (member: string) => mutation.assignTicket({ id, assignee: member });
  const all = () => mutation.closeAll();
  const read = () => mutation.markRead({ id }, { refetch: ['Notification'] });
  return [wrapped, assign, all, read];
}
