import { startMutation } from '../graphql';

const FIXED = 'fixed';
const settings = { text: 'from settings' } as const;

export function Effects(next: () => 'fixed') {
  const mutation = startMutation();
  return [
    mutation.addTodo({ text: next() }),
    mutation.addTodo({ text: FIXED }),
    mutation.addTodo({ text: settings.text }),
  ];
}
