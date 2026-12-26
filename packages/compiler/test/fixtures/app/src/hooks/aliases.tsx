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
  return String(table.todos(3)[0]?.done);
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
