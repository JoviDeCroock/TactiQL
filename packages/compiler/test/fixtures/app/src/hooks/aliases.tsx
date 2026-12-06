import type { User } from '../graphql';
import { useList, useMe, useProfile } from './aliasHooks';
import * as hooks from './aliasHooks';

// A hook called through a binding that cannot change, a property of a constant object,
// or either branch of a conditional: the caller's reads are merged into its query.
const useData = useProfile;
const table = { useProfile, todos: useList };

export function Aliased() {
  return useData()?.name;
}

export function Property() {
  return table.useProfile()?.id;
}

export function Renamed() {
  return table.todos(3)[0]?.done;
}

export function Namespace() {
  return hooks.useMe()?.name;
}

export function Either(props: { mine: boolean }) {
  const viewer = (props.mine ? useMe : useData)();
  return viewer?.avatar({ size: 2 });
}

export function Local() {
  const load = useList;
  return load(4)[0]?.text;
}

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
