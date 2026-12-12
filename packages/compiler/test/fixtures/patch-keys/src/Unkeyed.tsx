import { startMutation } from './graphql';

// A patch of an Account without its code, its key: refused (TACTIQL1071).
export function Unkeyed() {
  const mutation = startMutation();
  return () => mutation.rename({ code: 'a1', name: 'renamed' }, { patch: { __typename: 'Account', name: 'renamed' } });
}
