import { startMutation, startQuery } from './graphql';

// Every account, one by its code, and the ledger; the calls patch them by their keys.
export function Accounts({ out }: { out: Record<string, unknown> }) {
  const query = startQuery();
  const mutation = startMutation();
  out.rename = () => mutation.rename({ code: 'a1', name: 'renamed' }, { patch: { __typename: 'Account', code: 'a1', name: 'renamed' } });
  out.bump = () => mutation.bump({ id: 'l1', code: 'L', total: 9 }, { patch: { __typename: 'Ledger', id: 'l1', code: 'L', total: 9 } });
  const one = query.account({ code: 'a1' });
  return `${query.accounts.map((account) => `${account.code}:${account.name}`).join(' ')} | ${one ? one.name : '-'} | ${query.ledger.total}`;
}
