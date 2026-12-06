import { startQuery, type Todo } from '../graphql';

declare function load(): Promise<Todo>;

async function property<T>(props: { make: () => Promise<T> }) {
  return await props.make();
}

async function fixed(props: { make: () => Promise<Todo> }): Promise<Todo> {
  return await props.make();
}

// Callbacks whose code is out of sight: no reads can be added for them.
export async function OutOfSight() {
  return (await property({ make: load })).text;
}

export async function Passed(p: { make: () => Promise<Todo> }) {
  return (await property({ make: p.make })).text;
}

export async function NestedOutOfSight() {
  return (await property({ ...{ make: load } })).text;
}

// Not generic: it says it returns a Todo, not what it is given.
export async function NotGeneric() {
  const q = startQuery();
  return (await fixed({ make: async () => q.todo({ id: '2' })! })).text;
}
