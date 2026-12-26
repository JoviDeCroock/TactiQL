import type { User } from '../graphql';
import { useMe, useProfile } from './aliasHooks';

// Not followed: a `let` may hold another function by the call, and so may a property
// the module assigns.
let changing = useProfile;
const mutable = { useProfile };
mutable.useProfile = () => null;

export function Changing() {
  changing = useMe;
  return [changing()?.name, mutable.useProfile()?.name];
}

// Passed as a prop: the component cannot tell which hook it gets.
function Shell({ use }: { use: () => User | null | undefined }) {
  return use()?.name;
}

export function Host() {
  return <Shell use={useProfile} />;
}
