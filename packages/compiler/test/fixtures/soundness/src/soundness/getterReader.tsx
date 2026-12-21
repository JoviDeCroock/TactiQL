import type { Todo } from '../graphql';

export function Other({ get }: { get: () => Todo }) {
  return <i>{get().done}</i>;
}

export function Label({ get }: { get: () => Todo }) {
  return <b>{get() === get() ? 'same' : 'different'}</b>;
}
