import { startSubscription, type Todo } from '../graphql';

// Calls of one subscription field with the same arguments in one function are one operation, sent once: its
// document selects what each call reads, and each call folds the events with its own reducer and options. A call
// that reads what the shared document lacked would throw.
export function SharedLatest(authorId: string) {
  const subscription = startSubscription();
  const latest = subscription.todoAdded({ authorId });
  const texts = subscription.todoAdded({ authorId }, (all: string[] = [], todo) => [...all, todo.text]);
  const paused = subscription.todoAdded({ authorId }, { pause: !authorId });
  return [latest?.author?.name, texts, paused?.done];
}

// In a hook, and a field without arguments: a count of the events and the latest one.
function useSharedTicks() {
  const subscription = startSubscription();
  const count = subscription.tick((n: number = 0) => n + 1);
  const last = subscription.tick();
  return [count, last];
}
export function SharedTicks() {
  return useSharedTicks();
}

// Arguments of other values, or a literal beside a value: an operation each.
export function ApartValues(first: string, second: string) {
  const subscription = startSubscription();
  const one = subscription.todoAdded({ authorId: first });
  const two = subscription.todoAdded({ authorId: second });
  const three = subscription.todoAdded({ authorId: 'u1' });
  return [one?.text, two?.done, three?.id];
}

// The same text, of another declaration: an operation each.
export function ApartShadowed(authorId: string) {
  const subscription = startSubscription();
  const outer = subscription.todoAdded({ authorId });
  let inner: Todo | undefined;
  {
    const authorId = 'u2';
    inner = subscription.todoAdded({ authorId });
  }
  return [outer?.text, inner?.done];
}

// A read with a value declared after the first call: sent with the first call, it would be read before it is set.
export function ApartLater(authorId: string, extra: number) {
  const subscription = startSubscription();
  const plain = subscription.todoAdded({ authorId });
  const first = extra + 1;
  const counted = subscription.todoAdded({ authorId }, (_: number | undefined, todo) => todo.comments({ first }).length);
  return [plain?.text, counted];
}

// A value handed to a component, declared after the first call: the same.
function SharedAvatar({ todo, size }: { todo: Todo; size: number }) {
  return <i>{todo.author?.avatar({ size })}</i>;
}
export function ApartHanded({ base }: { base: number }) {
  const subscription = startSubscription();
  const plain = subscription.todoAdded({});
  const size = base * 2;
  const shown = subscription.todoAdded({});
  return <p>{plain?.text}{shown && <SharedAvatar todo={shown} size={size} />}</p>;
}

// A context of the call's own: urql would send the stream with the first call's.
export function ApartContext(authorId: string) {
  const subscription = startSubscription();
  const one = subscription.todoAdded({ authorId });
  const two = subscription.todoAdded({ authorId }, { context: { url: '/other' } });
  return [one?.text, two?.done];
}

// In two hooks: an operation each.
function useApartOne(authorId: string) {
  return startSubscription().todoAdded({ authorId });
}
function useApartTwo(authorId: string) {
  return startSubscription().todoAdded({ authorId });
}
export function ApartFunctions(authorId: string) {
  return [useApartOne(authorId)?.text, useApartTwo(authorId)?.done];
}
