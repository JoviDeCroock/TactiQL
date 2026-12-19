import { useSharedStore } from './store';

// The store of store.tsx, read with getState in a render and through the hook.
export function Reader() {
  return <p>{useSharedStore.getState().todo?.text}</p>;
}
export function HookReader() {
  const todo = useSharedStore((state) => state.todo);
  return <p>{todo?.done ? 'x' : ''}</p>;
}
