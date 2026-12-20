import { createContext, useContext } from 'react';
import { startQuery, type Todo } from '../graphql';
import { useMemo as useWrapped } from './ownRenderHooksMade';

// A provider's value made by a function of the project named useMemo (ownRenderHooksMade.ts), which wraps what its
// function returns: its code is followed as any function's, not taken for React's hook, and the readers' reads are in
// the query. Kept in a const, and given straight as the value.
type Held = { todo: Todo };
const OwnHookContext = createContext<{ value: Held } | null>(null);
function OwnHookReader() {
  return <output>{String(useContext(OwnHookContext)?.value.todo.author?.name)}</output>;
}

function OwnHookHeldProvider({ todo }: Held) {
  const value = useWrapped(() => ({ todo }), [todo]);
  return <OwnHookContext value={value}><OwnHookReader /></OwnHookContext>;
}
export function OwnHookHeld() {
  const todo = startQuery().todos({ limit: 75 })[0];
  return todo && <OwnHookHeldProvider todo={todo} />;
}

function OwnHookStraightProvider({ todo }: Held) {
  return <OwnHookContext value={useWrapped(() => ({ todo }), [todo])}><OwnHookReader /></OwnHookContext>;
}
export function OwnHookStraight() {
  const todo = startQuery().todos({ limit: 76 })[0];
  return todo && <OwnHookStraightProvider todo={todo} />;
}
